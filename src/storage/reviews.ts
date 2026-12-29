import { browser } from "wxt/browser";
import { z } from "zod/mini";
import {
	CommitSha,
	DiffId,
	FilePath,
	type MergeRequestRef,
	type Review,
	type ReviewLog,
	type ReviewLogs,
} from "../domain/types.ts";

const StoredReview = z.strictObject({
	headSha: CommitSha,
	diffId: DiffId,
	viewedAt: z.iso.datetime(),
});

const StoredLog = z.strictObject({
	v: z.literal(1),
	reviews: z.tuple([StoredReview], StoredReview),
});

export class UnreadableRecordError extends Error {
	override readonly name = "UnreadableRecordError";
}

const mergeRequestKey = (mr: MergeRequestRef) =>
	`${mr.instance}|${mr.user}|${mr.project}|${mr.iid}`;

export type StoredReviews = Readonly<{
	logs: ReviewLogs;
	/** Files whose record exists but can't be read. It is left untouched. */
	unreadable: readonly FilePath[];
}>;

export type ReviewStore = ReturnType<typeof createReviewStore>;

export function createReviewStore(mr: MergeRequestRef) {
	const prefix = `reviews|${mergeRequestKey(mr)}|`;
	const importedKey = `imported|${mergeRequestKey(mr)}`;
	const keyOf = (path: FilePath) => prefix + path;
	let queue: Promise<unknown> = Promise.resolve();

	const readLog = async (path: FilePath): Promise<ReviewLog | undefined> => {
		const key = keyOf(path);
		const raw = (await browser.storage.local.get(key))[key];
		if (raw === undefined) return undefined;
		const parsed = StoredLog.safeParse(raw);
		if (!parsed.success)
			throw new UnreadableRecordError(`Unreadable review record for ${path}`);
		return parsed.data.reviews;
	};

	// Writes of one tab run in order, so a quick tick and untick can't overtake each other.
	const enqueue = (write: () => Promise<void>): Promise<void> => {
		const result = queue.then(write);
		queue = result.catch(() => undefined);
		return result;
	};

	return {
		async load(): Promise<StoredReviews> {
			const logs = new Map<FilePath, ReviewLog>();
			const unreadable: FilePath[] = [];
			// Firefox before 143 can't list keys alone, so everything is read there.
			const keys =
				"getKeys" in browser.storage.local
					? (await browser.storage.local.getKeys()).filter((key) =>
							key.startsWith(prefix),
						)
					: null;
			for (const [key, raw] of Object.entries(
				await browser.storage.local.get(keys),
			)) {
				if (!key.startsWith(prefix)) continue;
				const path = FilePath.safeParse(key.slice(prefix.length));
				if (!path.success) continue;
				const parsed = StoredLog.safeParse(raw);
				if (parsed.success) logs.set(path.data, parsed.data.reviews);
				else unreadable.push(path.data);
			}
			return { logs, unreadable };
		},

		markViewed(path: FilePath, review: Review): Promise<void> {
			return enqueue(async () => {
				const log = await readLog(path);
				const last = log?.at(-1);
				// A tick on an older version's page must not bring back what was viewed since.
				if (last && last.diffId >= review.diffId) return;
				const reviews: ReviewLog = log ? [...log, review] : [review];
				await browser.storage.local.set({ [keyOf(path)]: { v: 1, reviews } });
			});
		},

		/**
		 * Forgets the last review, so the one before it counts again. Unticking on the page of an older
		 * version than that leaves it alone.
		 */
		undoViewed(path: FilePath, displayed: DiffId): Promise<void> {
			return enqueue(async () => {
				const [first, ...rest] = (await readLog(path)) ?? [];
				if (!first || (rest.at(-1) ?? first).diffId > displayed) return;
				if (rest.length === 0) return browser.storage.local.remove(keyOf(path));
				const reviews: ReviewLog = [first, ...rest.slice(0, -1)];
				await browser.storage.local.set({ [keyOf(path)]: { v: 1, reviews } });
			});
		},

		/** Whether ticks from before the extension was used were already taken over. */
		async isImported(): Promise<boolean> {
			return importedKey in (await browser.storage.local.get(importedKey));
		},

		async setImported(): Promise<void> {
			await browser.storage.local.set({ [importedKey]: true });
		},

		/** Runs on every change to this merge request's records, from any tab. */
		subscribe(onChange: () => void): () => void {
			const listener = (changes: Record<string, unknown>) => {
				if (Object.keys(changes).some((key) => key.startsWith(prefix)))
					onChange();
			};
			browser.storage.local.onChanged.addListener(listener);
			return () => browser.storage.local.onChanged.removeListener(listener);
		},
	};
}
