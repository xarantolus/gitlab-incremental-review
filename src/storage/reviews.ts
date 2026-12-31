import { browser } from "wxt/browser";
import { z } from "zod/mini";
import {
	changesFor,
	isSame,
	lastReview,
	merge,
	progressOf,
} from "../domain/progress.ts";
import {
	CommitSha,
	DiffId,
	FilePath,
	type MergeRequestRef,
	type Review,
	type ReviewLog,
	type ReviewLogs,
	type Version,
} from "../domain/types.ts";
import { log as logger } from "../log.ts";
import { mrKeyOfSynced, readSynced, writeSynced } from "./sync.ts";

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
	/** Files whose last change by the user was an untick. */
	unticked: ReadonlySet<FilePath>;
}>;

const recordsPrefix = (mrKey: string) => `reviews|${mrKey}|`;

/** When a file was last unticked. */
const untickedPrefix = (mrKey: string) => `unticked|${mrKey}|`;

const mrKeyOfLocal = (key: string): string | undefined =>
	/^(?:reviews|unticked)\|([^|]+\|\d+\|\d+\|\d+)\|/.exec(key)?.[1];

/** Chromium allows 120 writes to its sync storage per minute. */
const MAX_FIRST_UPLOADS = 100;

const EXISTING_SHARED = "existing-progress-shared";

/** GitLab doesn't say when its ticks were made, so they never win over a click we know of. */
const UNKNOWN_TIME = new Date(0).toISOString();

const viewedTime = (log: ReviewLog) => Date.parse(lastReview(log).viewedAt);

async function readLocal(mrKey: string) {
	const logs = new Map<FilePath, ReviewLog>();
	const unreadable: FilePath[] = [];
	const unticked = new Map<FilePath, number>();
	const reviews = recordsPrefix(mrKey);
	const unticks = untickedPrefix(mrKey);
	// Firefox before 143 can't list keys alone, so everything is read there.
	const keys =
		"getKeys" in browser.storage.local
			? (await browser.storage.local.getKeys()).filter(
					(key) => key.startsWith(reviews) || key.startsWith(unticks),
				)
			: null;
	for (const [key, raw] of Object.entries(
		await browser.storage.local.get(keys),
	)) {
		if (key.startsWith(unticks)) {
			const path = FilePath.safeParse(key.slice(unticks.length)).data;
			const time = z.int().safeParse(raw).data;
			if (path && time) unticked.set(path, time);
		} else if (key.startsWith(reviews)) {
			const path = FilePath.safeParse(key.slice(reviews.length)).data;
			if (!path) continue;
			const parsed = StoredLog.safeParse(raw);
			if (parsed.success) logs.set(path, parsed.data.reviews);
			else unreadable.push(path);
		}
	}
	return { logs, unreadable, unticked };
}

const logSync = (mrKey: string, message: string) => {
	const [instance, , project, iid] = mrKey.split("|");
	logger.info(`Sync of !${iid} (project ${project}, ${instance}): ${message}`);
};

/**
 * Adds this browser's progress to what is synced. `isOwnChange` tells a click here from data that
 * arrived, which may still be missing parts.
 */
async function upload(mrKey: string, isOwnChange: boolean): Promise<void> {
	const synced = await readSynced(mrKey);
	if (synced.kind === "unreadable") {
		logSync(mrKey, "not uploaded, because the synced progress can't be read.");
		return;
	}
	if (synced.kind === "incomplete" && !isOwnChange) return;
	const { logs, unticked } = await readLocal(mrKey);
	const theirs = synced.kind === "ready" ? synced.progress : new Map();
	const merged = merge(progressOf(logs, unticked), theirs);
	if (isSame(merged, theirs)) return;
	const written = await writeSynced(mrKey, merged);
	logSync(
		mrKey,
		written
			? `handed over to the browser's sync (files: ${merged.size}).`
			: "not uploaded, because newer merge requests take up all the space.",
	);
}

/** Uploads progress from before there was sync without opening each merge request; once per browser. */
export async function shareExistingProgress(): Promise<void> {
	const all = await browser.storage.local.get(null);
	if (all[EXISTING_SHARED] === true) return;
	const lastViewed = new Map<string, number>();
	for (const [key, raw] of Object.entries(all)) {
		const mrKey = mrKeyOfLocal(key);
		const log = StoredLog.safeParse(raw).data?.reviews;
		if (mrKey && log)
			lastViewed.set(
				mrKey,
				Math.max(lastViewed.get(mrKey) ?? 0, viewedTime(log)),
			);
	}
	const newest = [...lastViewed]
		.sort(([, a], [, b]) => b - a)
		.slice(0, MAX_FIRST_UPLOADS);
	for (const [mrKey] of newest) await upload(mrKey, true);
	await browser.storage.local.set({ [EXISTING_SHARED]: true });
}

/**
 * Keeps the browser's sync storage up to date; for the background. A sync can overwrite what we added
 * before the other browser saw it, so its changes are checked as well as our own.
 */
export function startUploading(): void {
	const waiting = new Map<string, boolean>();
	const add = (mrKey: string, isOwnChange: boolean) =>
		waiting.set(mrKey, isOwnChange || waiting.get(mrKey) === true);
	let running = false;
	const run = async () => {
		if (running) return;
		running = true;
		for (const [mrKey, isOwnChange] of waiting) {
			waiting.delete(mrKey);
			await upload(mrKey, isOwnChange).catch((error: unknown) =>
				logger.warn("Review progress could not be synced.", error),
			);
		}
		running = false;
	};
	browser.storage.local.onChanged.addListener((changes) => {
		for (const key of Object.keys(changes)) {
			const mrKey = mrKeyOfLocal(key);
			if (mrKey) add(mrKey, true);
		}
		void run();
	});
	browser.storage.sync.onChanged.addListener((changes) => {
		for (const [key, { newValue }] of Object.entries(changes)) {
			const mrKey = mrKeyOfSynced(key);
			// Without a value it was dropped to make room.
			if (mrKey && newValue) add(mrKey, false);
		}
		void run();
	});
}

export type ReviewStore = ReturnType<typeof createReviewStore>;

export function createReviewStore(mr: MergeRequestRef) {
	const mrKey = mergeRequestKey(mr);
	const prefix = recordsPrefix(mrKey);
	const importedKey = `imported|${mrKey}`;
	const outdatedTicksKey = `outdated-ticks|${mrKey}`;
	const keyOf = (path: FilePath) => prefix + path;
	const untickedKeyOf = (path: FilePath) => untickedPrefix(mrKey) + path;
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
						...(log ? [[keyOf(path), { v: 1, reviews: log }]] : []),
						...(untickedAt ? [[untickedKeyOf(path), untickedAt]] : []),
					]),
				),
				...(visible > 0 ? { [outdatedTicksKey]: true } : {}),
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
				const log = await readLog(path);
				// A tick on an older version's page must not bring back what was viewed since.
				if (log && lastReview(log).diffId >= id) return;
				const viewedAt = new Date(await nextTime(path, log)).toISOString();
				const review: Review = { headSha, diffId: id, viewedAt };
				await browser.storage.local.set({
					[keyOf(path)]: { v: 1, reviews: [...(log ?? []), review] },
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
					return [[keyOf(path), { v: 1, reviews: [...(log ?? []), review] }]];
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
				const log = await readLog(path);
				if (!log || lastReview(log).diffId > displayed) return;
				const reviews = log.slice(0, -1);
				await browser.storage.local.set({
					[untickedKeyOf(path)]: await nextTime(path, log),
					...(reviews.length > 0 ? { [keyOf(path)]: { v: 1, reviews } } : {}),
				});
				if (reviews.length === 0)
					await browser.storage.local.remove(keyOf(path));
			});
		},

		/** Whether ticks from before the extension was used were already taken over. */
		async isImported(): Promise<boolean> {
			return importedKey in (await browser.storage.local.get(importedKey));
		},

		async setImported(): Promise<void> {
			await browser.storage.local.set({ [importedKey]: true });
		},

		/** Whether progress came from another browser that GitLab's own ticks here don't show yet. */
		async hasOutdatedTicks(): Promise<boolean> {
			await queue;
			const stored = await browser.storage.local.get(outdatedTicksKey);
			return Boolean(stored[outdatedTicksKey]);
		},

		async setTicksUpToDate(): Promise<void> {
			await browser.storage.local.remove(outdatedTicksKey);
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
				if (Object.keys(changes).some((key) => key.startsWith(prefix)))
					onChange();
			};
			browser.storage.local.onChanged.addListener(listener);
			return () => browser.storage.local.onChanged.removeListener(listener);
		},
	};
}
