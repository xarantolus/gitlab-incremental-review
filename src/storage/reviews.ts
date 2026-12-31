import { browser } from "wxt/browser";
import { z } from "zod/mini";
import {
	type SharedProgress,
	takeOver,
	toShared,
} from "../domain/shared-progress.ts";
import {
	CommitSha,
	DiffId,
	FilePath,
	type MergeRequestRef,
	type Review,
	type ReviewLog,
	type ReviewLogs,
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
}>;

const recordsPrefix = (mrKey: string) => `reviews|${mrKey}|`;

/** Holds when the user last ticked or unticked a file of a merge request, in any browser. */
const CHANGED = "changed|";

/** Set while a merge request only holds progress from before there was sync. */
const UNTOUCHED = "untouched|";

/** Chromium allows 120 writes to its sync storage per minute. */
const MAX_FIRST_UPLOADS = 100;

const EXISTING_SHARED = "existing-progress-shared";

/**
 * How GitLab's own ticks in this browser relate to progress that came from another one. "added":
 * ticks may be missing. "replaced": there may also be ticks that no longer count.
 */
const OutdatedTicks = z.enum(["added", "replaced"]);
export type OutdatedTicks = z.infer<typeof OutdatedTicks>;

/** In an order that only depends on the contents. */
const sorted = (progress: SharedProgress): SharedProgress =>
	progress
		.map((version) => ({ ...version, files: version.files.toSorted() }))
		.sort((a, b) => a.diffId - b.diffId);

const readChangedAt = async (mrKey: string): Promise<number | undefined> => {
	const key = CHANGED + mrKey;
	return z.int().safeParse((await browser.storage.local.get(key))[key]).data;
};

const readUntouched = async (mrKey: string): Promise<boolean> => {
	const key = UNTOUCHED + mrKey;
	return (await browser.storage.local.get(key))[key] === true;
};

const lastViewedAt = (logs: Iterable<ReviewLog>): number =>
	Math.max(0, ...[...logs].flat().map((r) => Date.parse(r.viewedAt)));

async function readLogs(mrKey: string): Promise<StoredReviews> {
	const prefix = recordsPrefix(mrKey);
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
}

const logSync = (mrKey: string, message: string) => {
	const [instance, , project, iid] = mrKey.split("|");
	logger.info(`Sync of !${iid} (project ${project}, ${instance}): ${message}`);
};
const timeOf = (at: number) => new Date(at).toLocaleString();

/** Uploads the progress of a merge request if it is newer than what is synced. */
async function upload(mrKey: string): Promise<void> {
	// Read before the records: a tick in between then only leads to another upload.
	const at = (await readChangedAt(mrKey)) ?? 0;
	const synced = await readSynced(mrKey);
	if (synced.kind === "unreadable") {
		logSync(mrKey, "not uploaded, because the synced progress can't be read.");
		return;
	}
	if (synced.kind !== "none" && synced.at > at)
		logSync(
			mrKey,
			`progress from ${timeOf(synced.at)} has arrived. It is used once the merge request is open.`,
		);
	if (at === 0 || (synced.kind !== "none" && synced.at >= at)) return;
	const { logs } = await readLogs(mrKey);
	const untouched = await readUntouched(mrKey);
	const written = await writeSynced(mrKey, { at, untouched }, toShared(logs));
	logSync(
		mrKey,
		written
			? `handed ${logs.size} viewed files from ${timeOf(at)} to the browser's sync.`
			: "not uploaded, because newer merge requests take up all the space.",
	);
}

/**
 * Lets progress from before there was sync be uploaded without opening each merge request. Where
 * another browser was first, both are combined once the merge request is opened. Version 0.1.10 didn't
 * mark such progress, so that is made up for. Runs once per browser.
 */
export async function shareExistingProgress(): Promise<void> {
	const all = await browser.storage.local.get(null);
	if (all[EXISTING_SHARED] === true) return;
	const byMr = new Map<string, ReviewLog[]>();
	for (const [key, raw] of Object.entries(all)) {
		const mrKey = /^reviews\|([^|]+\|\d+\|\d+\|\d+)\|/.exec(key)?.[1];
		const reviews = StoredLog.safeParse(raw).data?.reviews;
		if (!mrKey || !reviews || UNTOUCHED + mrKey in all) continue;
		byMr.set(mrKey, [...(byMr.get(mrKey) ?? []), reviews]);
	}
	const newest = [...byMr]
		.map(([mrKey, logs]) => ({ mrKey, at: lastViewedAt(logs) }))
		.sort((a, b) => b.at - a.at)
		.slice(0, MAX_FIRST_UPLOADS);
	for (const { mrKey, at } of newest) {
		const known = all[CHANGED + mrKey];
		if (known === undefined) {
			if ((await readSynced(mrKey)).kind !== "none") continue;
		} else if (known !== at) continue;
		await browser.storage.local.set({
			[CHANGED + mrKey]: known === undefined ? at : at + 1,
			[UNTOUCHED + mrKey]: true,
		});
	}
	await browser.storage.local.set({ [EXISTING_SHARED]: true });
}

/**
 * Keeps the browser's sync storage up to date; for the background. A sync can overwrite newer progress
 * with older, so its changes are checked as well as our own.
 */
export function startUploading(): void {
	const waiting = new Set<string>();
	let running = false;
	const run = async () => {
		if (running) return;
		running = true;
		for (const mrKey of waiting) {
			waiting.delete(mrKey);
			await upload(mrKey).catch((error: unknown) =>
				logger.warn("Review progress could not be synced.", error),
			);
		}
		running = false;
	};
	browser.storage.local.onChanged.addListener((changes) => {
		for (const [key, { newValue }] of Object.entries(changes))
			if (key.startsWith(CHANGED) && newValue)
				waiting.add(key.slice(CHANGED.length));
		void run();
	});
	browser.storage.sync.onChanged.addListener((changes) => {
		for (const [key, { newValue }] of Object.entries(changes)) {
			const mrKey = mrKeyOfSynced(key);
			// Without a value it was dropped to make room.
			if (mrKey && newValue) waiting.add(mrKey);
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
	const changedKey = CHANGED + mrKey;
	const untouchedKey = UNTOUCHED + mrKey;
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

	/** Always later than what this browser knew, even if another computer's clock is ahead. */
	const nextChange = async () => ({
		[changedKey]: Math.max(Date.now(), ((await readChangedAt(mrKey)) ?? 0) + 1),
		[untouchedKey]: false,
	});

	const download = async () => {
		const { logs, unreadable } = await readLogs(mrKey);
		let changedAt = await readChangedAt(mrKey);
		const isFirst = changedAt === undefined;
		if (changedAt === undefined) {
			changedAt = lastViewedAt(logs.values());
			await browser.storage.local.set({
				[changedKey]: changedAt,
				[untouchedKey]: changedAt > 0,
			});
		}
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
		// Progress from before there was sync is combined, whichever is newer. Later the other browser may
		// have unticked files on purpose.
		const combine =
			synced.at !== changedAt &&
			(isFirst || (synced.untouched && (await readUntouched(mrKey))));
		if (synced.at <= changedAt && !combine) {
			logSync(
				mrKey,
				`progress here is up to date (here ${timeOf(changedAt)}, synced ${timeOf(synced.at)}).`,
			);
			return;
		}
		const replace = !combine && changedAt > 0;
		const result = takeOver({
			logs,
			shared: synced.progress,
			viewedAt: new Date(synced.at).toISOString(),
			replace,
		});
		const hasMore =
			combine &&
			JSON.stringify(sorted(toShared(result))) !==
				JSON.stringify(sorted(synced.progress));
		const records = [...result]
			.filter(([path, log]) => log !== logs.get(path))
			.filter(([path]) => !unreadable.includes(path))
			.map(([path, reviews]) => [keyOf(path), { v: 1, reviews }]);
		const gone = [...logs.keys()].filter((path) => !result.has(path));
		// If this is interrupted, files are shown again rather than hidden, and the rest is made up for.
		if (gone.length > 0) await browser.storage.local.remove(gone.map(keyOf));
		await browser.storage.local.set({
			...Object.fromEntries(records),
			[changedKey]: hasMore ? Math.max(changedAt, synced.at) + 1 : synced.at,
			[untouchedKey]: synced.untouched,
			[outdatedTicksKey]: (replace
				? "replaced"
				: "added") satisfies OutdatedTicks,
		});
		logSync(
			mrKey,
			`${combine ? "combined progress to" : "took over"} ${result.size} viewed files from ${timeOf(synced.at)}.`,
		);
	};

	return {
		/** Takes over progress from another browser if it is newer. Without sync, nothing happens. */
		download(): Promise<void> {
			return enqueue(download).catch((error: unknown) =>
				logger.warn("Synced review progress could not be read.", error),
			);
		},

		async load(): Promise<StoredReviews> {
			await queue;
			return readLogs(mrKey);
		},

		/** Ticks taken over from GitLab are no change by the user, so they never win over another browser. */
		markViewed(
			path: FilePath,
			review: Review,
			{ takenOver = false } = {},
		): Promise<void> {
			return enqueue(async () => {
				const log = await readLog(path);
				const last = log?.at(-1);
				// A tick on an older version's page must not bring back what was viewed since.
				if (last && last.diffId >= review.diffId) return;
				const reviews: ReviewLog = log ? [...log, review] : [review];
				await browser.storage.local.set({
					[keyOf(path)]: { v: 1, reviews },
					...(takenOver ? {} : await nextChange()),
				});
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
				if (rest.length === 0) {
					await browser.storage.local.remove(keyOf(path));
					await browser.storage.local.set(await nextChange());
					return;
				}
				const reviews: ReviewLog = [first, ...rest.slice(0, -1)];
				await browser.storage.local.set({
					[keyOf(path)]: { v: 1, reviews },
					...(await nextChange()),
				});
			});
		},

		/** Whether ticks from before the extension was used were already taken over. */
		async isImported(): Promise<boolean> {
			return importedKey in (await browser.storage.local.get(importedKey));
		},

		async setImported(): Promise<void> {
			await browser.storage.local.set({ [importedKey]: true });
		},

		async outdatedTicks(): Promise<OutdatedTicks | undefined> {
			await queue;
			const stored = await browser.storage.local.get(outdatedTicksKey);
			return OutdatedTicks.safeParse(stored[outdatedTicksKey]).data;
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
