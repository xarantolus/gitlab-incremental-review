import { browser } from "wxt/browser";
import { z } from "zod/mini";
import {
	CommitSha,
	DiffId,
	type FilePath,
	type Review,
	type ReviewLog,
} from "../domain/types.ts";
import { fileKey, type MrKey, parseFileKey } from "./keys.ts";

const StoredReview = z.strictObject({
	headSha: CommitSha,
	diffId: DiffId,
	viewedAt: z.iso.datetime(),
});

export const StoredLog = z.strictObject({
	v: z.literal(1),
	reviews: z.tuple([StoredReview], StoredReview),
});

export class UnreadableRecordError extends Error {
	override readonly name = "UnreadableRecordError";
}

export async function readLocal(mrKey: MrKey) {
	const logs = new Map<FilePath, ReviewLog>();
	const unreadable: FilePath[] = [];
	const unticked = new Map<FilePath, number>();
	// Firefox before 143 can't list keys alone, so everything is read there.
	const keys =
		"getKeys" in browser.storage.local
			? (await browser.storage.local.getKeys()).filter(
					(key) => parseFileKey(key)?.mrKey === mrKey,
				)
			: null;
	for (const [key, raw] of Object.entries(
		await browser.storage.local.get(keys),
	)) {
		const file = parseFileKey(key);
		if (file?.mrKey !== mrKey) continue;
		const { record, path } = file;
		switch (record) {
			case "unticked": {
				const time = z.int().safeParse(raw).data;
				if (time) unticked.set(path, time);
				break;
			}
			case "reviews": {
				const parsed = StoredLog.safeParse(raw);
				if (parsed.success) logs.set(path, parsed.data.reviews);
				else unreadable.push(path);
				break;
			}
			default:
				record satisfies never;
		}
	}
	return { logs, unreadable, unticked };
}

/** A file's log alone. Unlike `readLocal` it fails if that can't be read, so it isn't overwritten. */
export async function readLog(
	mrKey: MrKey,
	path: FilePath,
): Promise<ReviewLog | undefined> {
	const key = fileKey("reviews", mrKey, path);
	const raw = (await browser.storage.local.get(key))[key];
	if (raw === undefined) return undefined;
	const parsed = StoredLog.safeParse(raw);
	if (!parsed.success)
		throw new UnreadableRecordError(`Unreadable review record for ${path}`);
	return parsed.data.reviews;
}

/** What is stored for a file's log. */
export const logRecord = (reviews: readonly Review[]) => ({ v: 1, reviews });
