import { browser } from "wxt/browser";
import { z } from "zod/mini";
import {
	changesFor,
	lastReview,
	merge,
	progressOf,
	viewedTime,
} from "../domain/progress.ts";
import type {
	DiffId,
	FilePath,
	MergeRequestRef,
	Review,
	ReviewLog,
	ReviewLogs,
	Version,
} from "../domain/types.ts";
import { log as logger } from "../log.ts";
import {
	fileKey,
	importedKey,
	mrKeyOf,
	mrKeyOfSynced,
	outdatedTicksKey,
	parseFileKey,
} from "./keys.ts";
import { logRecord, readLocal, readLog } from "./local.ts";
import { logSync, readSynced } from "./sync.ts";

export type StoredReviews = Readonly<{
	logs: ReviewLogs;
	/** Files whose record exists but can't be read. It is left untouched. */
	unreadable: readonly FilePath[];
	/** Files whose last change by the user was an untick. */
	unticked: ReadonlySet<FilePath>;
}>;

/** GitLab doesn't say when its ticks were made, so they never win over a click we know of. */
const UNKNOWN_TIME = new Date(0).toISOString();

export type ReviewStore = ReturnType<typeof createReviewStore>;

export function createReviewStore(mr: MergeRequestRef) {
	const mrKey = mrKeyOf(mr);
	const imported = importedKey(mrKey);
	const outdatedTicks = outdatedTicksKey(mrKey);
	const keyOf = (path: FilePath) => fileKey("reviews", mrKey, path);
	const untickedKeyOf = (path: FilePath) => fileKey("unticked", mrKey, path);
	let queue: Promise<unknown> = Promise.resolve();

	// Writes of one tab run in order, so a quick tick and untick can't overtake each other.
	const enqueue = (write: () => Promise<void>): Promise<void> => {
		const result = queue.then(write);
		queue = result.catch(() => undefined);
		return result;
	};

	/** Always later than what is known about the file, even if another computer's clock is ahead. */
	const nextTime = async (path: FilePath, log: ReviewLog | undefined) => {
		const key = untickedKeyOf(path);
		const stored = (await browser.storage.local.get(key))[key];
		const unticked = z.int().safeParse(stored).data ?? 0;
		const viewed = log ? viewedTime(log) : 0;
		return Math.max(Date.now(), unticked + 1, viewed + 1);
	};

	const download = async () => {
		const synced = await readSynced(mrKey);
		if (synced.kind !== "ready") {
			const reason = {
				none: "nothing has arrived from another browser.",
				incomplete: "only a part has arrived from another browser.",
				unreadable: "the synced progress can't be read and is left alone.",
			}[synced.kind];
			logSync(mrKey, reason);
			return;
		}
		const { logs, unreadable, unticked } = await readLocal(mrKey);
		const ours = progressOf(logs, unticked);
		const changes = changesFor(logs, ours, merge(ours, synced.progress)).filter(
			({ path }) => !unreadable.includes(path),
		);
		const visible = changes.filter((c) => c.isVisible).length;
		if (changes.length > 0) {
			await browser.storage.local.set({
				...Object.fromEntries(
					changes.flatMap(({ path, log, untickedAt }) => [
						...(log ? [[keyOf(path), logRecord(log)]] : []),
						...(untickedAt ? [[untickedKeyOf(path), untickedAt]] : []),
					]),
				),
				...(visible > 0 ? { [outdatedTicks]: true } : {}),
			});
			const gone = changes.filter((c) => !c.log && logs.has(c.path));
			if (gone.length > 0)
				await browser.storage.local.remove(gone.map((c) => keyOf(c.path)));
		}
		logSync(
			mrKey,
			visible > 0
				? `took over progress from another browser (files: ${visible}).`
				: "progress here is up to date.",
		);
	};

	return {
		/** Takes over newer progress from another browser. Without sync, nothing happens. */
		download(): Promise<void> {
			return enqueue(download).catch((error: unknown) =>
				logger.warn("Synced review progress could not be read.", error),
			);
		},

		async load(): Promise<StoredReviews> {
			await queue;
			const { logs, unreadable, unticked } = await readLocal(mrKey);
			const isLast = ([path, time]: [FilePath, number]) => {
				const log = logs.get(path);
				return !log || viewedTime(log) <= time;
			};
			return {
				logs,
				unreadable,
				unticked: new Set([...unticked].filter(isLast).map(([path]) => path)),
			};
		},

		markViewed(
			path: FilePath,
			{ headSha, id }: Pick<Version, "headSha" | "id">,
		): Promise<void> {
			return enqueue(async () => {
				const log = await readLog(mrKey, path);
				// A tick on an older version's page must not bring back what was viewed since.
				if (log && lastReview(log).diffId >= id) return;
				const viewedAt = new Date(await nextTime(path, log)).toISOString();
				const review: Review = { headSha, diffId: id, viewedAt };
				await browser.storage.local.set({
					[keyOf(path)]: logRecord([...(log ?? []), review]),
				});
			});
		},

		/** Takes over ticks GitLab has, in one step. */
		importTicks(
			ticks: ReadonlyMap<FilePath, Pick<Version, "headSha" | "id">>,
		): Promise<void> {
			return enqueue(async () => {
				const { logs, unreadable } = await readLocal(mrKey);
				const records = [...ticks].flatMap(([path, { headSha, id }]) => {
					const log = logs.get(path);
					if (unreadable.includes(path)) return [];
					if (log && lastReview(log).diffId >= id) return [];
					const viewedAt = log ? lastReview(log).viewedAt : UNKNOWN_TIME;
					const review: Review = { headSha, diffId: id, viewedAt };
					return [[keyOf(path), logRecord([...(log ?? []), review])]];
				});
				await browser.storage.local.set(Object.fromEntries(records));
			});
		},

		/**
		 * Forgets the last review, so the one before it counts again. Unticking on the page of an older
		 * version than that leaves it alone.
		 */
		undoViewed(path: FilePath, displayed: DiffId): Promise<void> {
			return enqueue(async () => {
				const log = await readLog(mrKey, path);
				if (!log || lastReview(log).diffId > displayed) return;
				const reviews = log.slice(0, -1);
				await browser.storage.local.set({
					[untickedKeyOf(path)]: await nextTime(path, log),
					...(reviews.length > 0 ? { [keyOf(path)]: logRecord(reviews) } : {}),
				});
				if (reviews.length === 0)
					await browser.storage.local.remove(keyOf(path));
			});
		},

		/** Whether ticks from before the extension was used were already taken over. */
		async isImported(): Promise<boolean> {
			return imported in (await browser.storage.local.get(imported));
		},

		async setImported(): Promise<void> {
			await browser.storage.local.set({ [imported]: true });
		},

		/** Whether progress came from another browser that GitLab's own ticks here don't show yet. */
		async hasOutdatedTicks(): Promise<boolean> {
			await queue;
			const stored = await browser.storage.local.get(outdatedTicks);
			return Boolean(stored[outdatedTicks]);
		},

		async setTicksUpToDate(): Promise<void> {
			await browser.storage.local.remove(outdatedTicks);
		},

		/** Takes over progress from other browsers as it arrives. */
		keepDownloading(): () => void {
			const listener = (changes: Record<string, unknown>) => {
				if (Object.keys(changes).some((key) => mrKeyOfSynced(key) === mrKey))
					void this.download();
			};
			browser.storage.sync.onChanged.addListener(listener);
			void this.download();
			return () => browser.storage.sync.onChanged.removeListener(listener);
		},

		/** Runs on every change to this merge request's records, from any tab. */
		subscribe(onChange: () => void): () => void {
			const listener = (changes: Record<string, unknown>) => {
				const isOurs = (key: string) => {
					const file = parseFileKey(key);
					return file?.record === "reviews" && file.mrKey === mrKey;
				};
				if (Object.keys(changes).some(isOurs)) onChange();
			};
			browser.storage.local.onChanged.addListener(listener);
			return () => browser.storage.local.onChanged.removeListener(listener);
		},
	};
}
