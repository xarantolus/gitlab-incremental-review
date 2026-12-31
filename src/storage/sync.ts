import { browser } from "wxt/browser";
import { z } from "zod/mini";
import type { SharedProgress } from "../domain/shared-progress.ts";
import { CommitSha, DiffId, FilePath } from "../domain/types.ts";

/** The browser's limits are 8,192 bytes per item, 102,400 bytes and 512 items in total. */
const PART_LENGTH = 7500;
const MAX_LENGTH = 100_000;
const MAX_ITEMS = 500;

const Part = z.strictObject({
	v: z.literal(1),
	/** When the user last ticked or unticked a file of this merge request. */
	at: z.int(),
	parts: z.int().check(z.positive()),
	data: z.string(),
	/** Set while it only holds progress from before there was sync. */
	untouched: z.optional(z.literal(true)),
});
type Part = z.infer<typeof Part>;

const Progress = z.array(
	z.strictObject({
		headSha: CommitSha,
		diffId: DiffId,
		files: z.array(FilePath),
	}),
);

export type SyncedProgress =
	| Readonly<{ kind: "none" }>
	/** Written by a newer version of the extension, or damaged. It is left untouched. */
	| Readonly<{ kind: "unreadable" }>
	/** Its parts belong to different states, because not all of them have arrived. */
	| Readonly<{ kind: "incomplete"; at: number }>
	| Readonly<{
			kind: "ready";
			at: number;
			untouched: boolean;
			progress: SharedProgress;
	  }>;

const PREFIX = "mr|";
const prefixOf = (mrKey: string) => `${PREFIX}${mrKey}|`;

/** The merge request a synced item belongs to. */
export const mrKeyOfSynced = (key: string): string | undefined =>
	/^mr\|(.+)\|\d+$/.exec(key)?.[1];

const pipe = (bytes: BlobPart, through: GenericTransformStream) =>
	new Response(new Blob([bytes]).stream().pipeThrough(through));

async function pack(progress: SharedProgress): Promise<string> {
	const packed = await pipe(
		JSON.stringify(progress),
		new CompressionStream("deflate-raw"),
	).arrayBuffer();
	return btoa(
		Array.from(new Uint8Array(packed), (b) => String.fromCharCode(b)).join(""),
	);
}

async function unpack(data: string): Promise<SharedProgress | undefined> {
	try {
		const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
		const json: unknown = await pipe(
			bytes,
			new DecompressionStream("deflate-raw"),
		).json();
		return Progress.safeParse(json).data;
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
	const { at, parts } = first;
	let data = "";
	for (let i = 0; i < parts; i++) {
		if (!(`${prefix}${i}` in all)) return { kind: "incomplete", at };
		const part = Part.safeParse(all[`${prefix}${i}`]).data;
		if (!part) return { kind: "unreadable" };
		if (part.at !== at) return { kind: "incomplete", at };
		data += part.data;
	}
	const progress = await unpack(data);
	return progress
		? { kind: "ready", at, untouched: first.untouched ?? false, progress }
		: { kind: "unreadable" };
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
	{ at, untouched }: Readonly<{ at: number; untouched: boolean }>,
	progress: SharedProgress,
): Promise<boolean> {
	const prefix = prefixOf(mrKey);
	const data = await pack(progress);
	const parts = Math.ceil(data.length / PART_LENGTH);
	const items = Object.fromEntries(
		Array.from({ length: parts }, (_, i): [string, Part] => [
			`${prefix}${i}`,
			{
				v: 1,
				at,
				parts,
				...(untouched ? { untouched } : {}),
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
