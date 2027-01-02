import { browser } from "wxt/browser";
import { isSame, merge, progressOf, viewedTime } from "../domain/progress.ts";
import { log as logger } from "../log.ts";
import {
	EXISTING_SHARED_KEY,
	type MrKey,
	mrKeyOfSynced,
	parseFileKey,
} from "./keys.ts";
import { readLocal, StoredLog } from "./local.ts";
import { logSync, readSynced, writeSynced } from "./sync.ts";

/** Chromium allows 120 writes to its sync storage per minute. */
const MAX_FIRST_UPLOADS = 100;

/**
 * Adds this browser's progress to what is synced. `isOwnChange` tells a click here from data that
 * arrived, which may still be missing parts.
 */
async function upload(mrKey: MrKey, isOwnChange: boolean): Promise<void> {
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
	if (all[EXISTING_SHARED_KEY] === true) return;
	const lastViewed = new Map<MrKey, number>();
	for (const [key, raw] of Object.entries(all)) {
		const mrKey = parseFileKey(key)?.mrKey;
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
	await browser.storage.local.set({ [EXISTING_SHARED_KEY]: true });
}

/**
 * Keeps the browser's sync storage up to date; for the background. A sync can overwrite what we added
 * before the other browser saw it, so its changes are checked as well as our own. `finished` waits
 * for the uploads that are under way.
 */
export function startUploading(): Readonly<{ finished(): Promise<void> }> {
	const waiting = new Map<MrKey, boolean>();
	const add = (mrKey: MrKey, isOwnChange: boolean) =>
		waiting.set(mrKey, isOwnChange || waiting.get(mrKey) === true);
	let running = false;
	let current = Promise.resolve();
	const uploadWaiting = async () => {
		running = true;
		for (const [mrKey, isOwnChange] of waiting) {
			waiting.delete(mrKey);
			await upload(mrKey, isOwnChange).catch((error: unknown) =>
				logger.warn("Review progress could not be synced.", error),
			);
		}
		running = false;
	};
	const run = () => {
		if (!running) current = uploadWaiting();
	};
	browser.storage.local.onChanged.addListener((changes) => {
		for (const key of Object.keys(changes)) {
			const mrKey = parseFileKey(key)?.mrKey;
			if (mrKey) add(mrKey, true);
		}
		run();
	});
	browser.storage.sync.onChanged.addListener((changes) => {
		for (const [key, { newValue }] of Object.entries(changes)) {
			const mrKey = mrKeyOfSynced(key);
			// Without a value it was dropped to make room.
			if (mrKey && newValue) add(mrKey, false);
		}
		run();
	});
	return { finished: () => current };
}
