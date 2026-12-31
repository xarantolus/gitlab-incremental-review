import { browser } from "wxt/browser";
import { z } from "zod/mini";
import type { FileProgress, Progress } from "../domain/progress.ts";
import { CommitSha, DiffId, FilePath } from "../domain/types.ts";

/** The browser's limits are 8,192 bytes per item, 102,400 bytes and 512 items in total. */
const PART_LENGTH = 7500;
const MAX_LENGTH = 100_000;
const MAX_ITEMS = 500;

const Part = z.strictObject({
	v: z.literal([1, 2]),
	/** When the user last ticked or unticked a file of this merge request. */
	at: z.int(),
	parts: z.int().check(z.positive()),
	/** The same for all parts that were written together. */
	id: z.optional(z.string()),
	data: z.string(),
	/** Only in version 1. */
	untouched: z.optional(z.literal(true)),
});
type Part = z.infer<typeof Part>;

const Version = { headSha: CommitSha, diffId: DiffId };
const Time = z.int().check(z.nonnegative());

/** Written until 0.1.11. It knows neither when a file was ticked nor what was unticked. */
const DataV1 = z.array(
	z.strictObject({ ...Version, files: z.array(FilePath) }),
);
const DataV2 = z.strictObject({
	viewed: z.array(
		z.strictObject({
			...Version,
			files: z.array(z.tuple([FilePath, Time])),
		}),
	),
	unticked: z.array(z.tuple([FilePath, Time])),
});

export type SyncedProgress =
	| Readonly<{ kind: "none" }>
	/** Written by a newer version of the extension. It is left untouched. */
	| Readonly<{ kind: "unreadable" }>
	/** Its parts don't belong together, because not all of them have arrived. */
	| Readonly<{ kind: "incomplete" }>
	| Readonly<{ kind: "ready"; progress: Progress }>;

const PREFIX = "mr|";
const prefixOf = (mrKey: string) => `${PREFIX}${mrKey}|`;

/** The merge request a synced item belongs to. */
export const mrKeyOfSynced = (key: string): string | undefined =>
	/^mr\|(.+)\|\d+$/.exec(key)?.[1];

const pipe = (bytes: BlobPart, through: GenericTransformStream) =>
	new Response(new Blob([bytes]).stream().pipeThrough(through));

async function pack(progress: Progress): Promise<string> {
	const viewed = new Map<string, z.infer<typeof DataV2>["viewed"][number]>();
	const unticked: [FilePath, number][] = [];
	for (const [path, { time, unticked: isUnticked, version }] of progress) {
		if (isUnticked) unticked.push([path, time]);
		if (!version) continue;
		const key = `${version.diffId} ${version.headSha}`;
		const group = viewed.get(key) ?? { ...version, files: [] };
		group.files.push([path, time]);
		viewed.set(key, group);
	}
	const data: z.infer<typeof DataV2> = {
		viewed: [...viewed.values()],
		unticked,
	};
	const packed = await pipe(
		JSON.stringify(data),
		new CompressionStream("deflate-raw"),
	).arrayBuffer();
	return btoa(
		Array.from(new Uint8Array(packed), (b) => String.fromCharCode(b)).join(""),
	);
}

function parseData(json: unknown): Progress | undefined {
	const old = DataV1.safeParse(json).data;
	const data = old
		? {
				viewed: old.map(({ files, ...version }) => ({
					...version,
					files: files.map((path) => [path, 0] as const),
				})),
				unticked: [],
			}
		: DataV2.safeParse(json).data;
	const unticked = new Set(data?.unticked.map(([path]) => path));
	return (
		data &&
		new Map<FilePath, FileProgress>([
			...data.unticked.map(
				([path, time]) =>
					[path, { time, unticked: true, version: undefined }] as const,
			),
			...data.viewed.flatMap(({ headSha, diffId, files }) =>
				files.map(
					([path, time]) =>
						[
							path,
							{
								time,
								unticked: unticked.has(path),
								version: { headSha, diffId },
							},
						] as const,
				),
			),
		])
	);
}

async function unpack(data: string): Promise<Progress | undefined> {
	try {
		const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
		return parseData(
			await pipe(bytes, new DecompressionStream("deflate-raw")).json(),
		);
	} catch {
		return undefined;
	}
}

export async function readSynced(mrKey: string): Promise<SyncedProgress> {
	const prefix = prefixOf(mrKey);
	const all = await browser.storage.sync.get(null);
	if (!(`${prefix}0` in all)) return { kind: "none" };
	const first = Part.safeParse(all[`${prefix}0`]).data;
	if (!first) return { kind: "unreadable" };
	let data = "";
	for (let i = 0; i < first.parts; i++) {
		if (!(`${prefix}${i}` in all)) return { kind: "incomplete" };
		const part = Part.safeParse(all[`${prefix}${i}`]).data;
		if (!part) return { kind: "unreadable" };
		if (part.at !== first.at || part.id !== first.id)
			return { kind: "incomplete" };
		data += part.data;
	}
	const progress = await unpack(data);
	return progress ? { kind: "ready", progress } : { kind: "incomplete" };
}

const lengthOf = (items: Readonly<Record<string, unknown>>) =>
	Object.entries(items).reduce(
		(sum, [key, value]) => sum + key.length + JSON.stringify(value).length,
		0,
	);

/**
 * Makes room by dropping the merge requests that were reviewed longest ago. False if this one would
 * have to be dropped itself.
 */
export async function writeSynced(
	mrKey: string,
	progress: Progress,
): Promise<boolean> {
	const prefix = prefixOf(mrKey);
	const at = Math.max(0, ...[...progress.values()].map((f) => f.time));
	const id = crypto.randomUUID().slice(0, 8);
	const data = await pack(progress);
	const parts = Math.ceil(data.length / PART_LENGTH);
	const items = Object.fromEntries(
		Array.from({ length: parts }, (_, i): [string, Part] => [
			`${prefix}${i}`,
			{
				v: 2,
				at,
				parts,
				id,
				data: data.slice(i * PART_LENGTH, (i + 1) * PART_LENGTH),
			},
		]),
	);
	let length = lengthOf(items);
	let count = parts;
	if (length > MAX_LENGTH)
		throw new Error("This merge request has too many files to sync.");

	const others = new Map<
		string,
		{ at: number; items: Record<string, unknown> }
	>();
	const removed: string[] = [];
	for (const [key, value] of Object.entries(
		await browser.storage.sync.get(null),
	)) {
		const owner = mrKeyOfSynced(key);
		if (owner === mrKey) {
			if (!(key in items)) removed.push(key);
			continue;
		}
		// What can't be read is kept, so it counts as the newest.
		const itemAt = Part.safeParse(value).data?.at ?? Number.POSITIVE_INFINITY;
		const other = others.get(owner ?? key) ?? { at: itemAt, items: {} };
		other.at = Math.max(other.at, itemAt);
		other.items[key] = value;
		others.set(owner ?? key, other);
	}
	let isFull = false;
	for (const other of [...others.values()].sort((a, b) => b.at - a.at)) {
		const keys = Object.keys(other.items);
		length += lengthOf(other.items);
		count += keys.length;
		isFull ||= length > MAX_LENGTH || count > MAX_ITEMS;
		if (isFull && other.at > at) return false;
		if (isFull && other.at !== Number.POSITIVE_INFINITY) removed.push(...keys);
	}
	if (removed.length > 0) await browser.storage.sync.remove(removed);
	await browser.storage.sync.set(items);
	return true;
}
