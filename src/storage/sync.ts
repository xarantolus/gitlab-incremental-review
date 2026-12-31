import { browser } from "wxt/browser";
import { z } from "zod/mini";
import type { FileProgress, Progress } from "../domain/progress.ts";
import { CommitSha, DiffId, FilePath } from "../domain/types.ts";
import { log as logger } from "../log.ts";
import { describeMr, type MrKey, mrKeyOfSynced, syncedKey } from "./keys.ts";

/** The browser's limits are 8,192 bytes per item, 102,400 bytes and 512 items in total. */
const PART_LENGTH = 7500;
const MAX_LENGTH = 100_000;
const MAX_ITEMS = 500;

const AnyPart = {
	/** When the user last ticked or unticked a file of this merge request. */
	at: z.int(),
	parts: z.int().check(z.positive()),
	data: z.string(),
};
/** Written until 0.1.11. */
const PartV1 = z.strictObject({
	...AnyPart,
	v: z.literal(1),
	untouched: z.optional(z.literal(true)),
});
const PartV2 = z.strictObject({
	...AnyPart,
	v: z.literal(2),
	/** The same for all parts that were written together. */
	id: z.string(),
});
const Part = z.discriminatedUnion("v", [PartV1, PartV2]);
type Part = z.infer<typeof Part>;
type PartV2 = z.infer<typeof PartV2>;

const belongTogether = (a: Part, b: Part) =>
	a.at === b.at && (a.v === 2 && b.v === 2 ? a.id === b.id : a.v === b.v);

const Version = { headSha: CommitSha, diffId: DiffId };
const Time = z.int().check(z.nonnegative());

/** It knows neither when a file was ticked nor what was unticked. */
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
type DataV2 = z.infer<typeof DataV2>;

export const logSync = (mrKey: MrKey, message: string) =>
	logger.info(`Sync of ${describeMr(mrKey)}: ${message}`);

export type SyncedProgress =
	| Readonly<{ kind: "none" }>
	/** Written by a newer version of the extension. It is left untouched. */
	| Readonly<{ kind: "unreadable" }>
	/** Its parts don't belong together, because not all of them have arrived. */
	| Readonly<{ kind: "incomplete" }>
	| Readonly<{ kind: "ready"; progress: Progress }>;

const pipe = (bytes: BlobPart, through: GenericTransformStream) =>
	new Response(new Blob([bytes]).stream().pipeThrough(through));

async function pack(progress: Progress): Promise<string> {
	const viewed = new Map<string, DataV2["viewed"][number]>();
	const unticked: [FilePath, number][] = [];
	for (const [path, { kind, time, version }] of progress) {
		if (kind === "unticked") unticked.push([path, time]);
		if (!version) continue;
		const key = `${version.diffId} ${version.headSha}`;
		const group = viewed.get(key) ?? { ...version, files: [] };
		group.files.push([path, time]);
		viewed.set(key, group);
	}
	const data: DataV2 = {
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

const withoutTimes = ({
	files,
	...version
}: z.infer<typeof DataV1>[number]): DataV2["viewed"][number] => ({
	...version,
	files: files.map((path) => [path, 0]),
});

function progressIn({ viewed, unticked }: DataV2): Progress {
	const progress = new Map<FilePath, FileProgress>();
	const untickedPaths = new Set(unticked.map(([path]) => path));
	for (const [path, time] of unticked)
		progress.set(path, { kind: "unticked", time, version: undefined });
	for (const { files, ...version } of viewed)
		for (const [path, time] of files) {
			const kind = untickedPaths.has(path) ? "unticked" : "viewed";
			progress.set(path, { kind, time, version });
		}
	return progress;
}

function parseData(v: Part["v"], json: unknown): Progress | undefined {
	switch (v) {
		case 1: {
			const data = DataV1.safeParse(json).data;
			return (
				data && progressIn({ viewed: data.map(withoutTimes), unticked: [] })
			);
		}
		case 2: {
			const data = DataV2.safeParse(json).data;
			return data && progressIn(data);
		}
		default:
			return v satisfies never;
	}
}

async function unpack(
	v: Part["v"],
	data: string,
): Promise<Progress | undefined> {
	try {
		const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
		return parseData(
			v,
			await pipe(bytes, new DecompressionStream("deflate-raw")).json(),
		);
	} catch {
		return undefined;
	}
}

export async function readSynced(mrKey: MrKey): Promise<SyncedProgress> {
	const all = await browser.storage.sync.get(null);
	const firstKey = syncedKey(mrKey, 0);
	if (!(firstKey in all)) return { kind: "none" };
	const first = Part.safeParse(all[firstKey]).data;
	if (!first) return { kind: "unreadable" };
	let data = "";
	for (let i = 0; i < first.parts; i++) {
		const key = syncedKey(mrKey, i);
		if (!(key in all)) return { kind: "incomplete" };
		const part = Part.safeParse(all[key]).data;
		if (!part) return { kind: "unreadable" };
		if (!belongTogether(part, first)) return { kind: "incomplete" };
		data += part.data;
	}
	const progress = await unpack(first.v, data);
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
	mrKey: MrKey,
	progress: Progress,
): Promise<boolean> {
	const at = Math.max(0, ...[...progress.values()].map((f) => f.time));
	const id = crypto.randomUUID().slice(0, 8);
	const data = await pack(progress);
	const parts = Math.ceil(data.length / PART_LENGTH);
	const items = Object.fromEntries(
		Array.from({ length: parts }, (_, i): [string, PartV2] => [
			syncedKey(mrKey, i),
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
