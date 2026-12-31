import {
	type FileState,
	type ReviewState,
	ticksForGitlab,
	ticksWeMissed,
	versionsTickedInGitlab,
} from "./domain/file-states.ts";
import type {
	ChangedFile,
	CodeReviewId,
	CommitSha,
	FilePath,
	Version,
} from "./domain/types.ts";
import { messageOf } from "./errors.ts";
import {
	type DiffsApp,
	gitlabViewedIds,
	setGitlabViewedIds,
} from "./gitlab/diffs-app.ts";
import { log } from "./log.ts";
import type { ReviewStore } from "./storage/reviews.ts";

/** Keeps our progress and GitLab's own Viewed ticks in line. */
export function createGitlabTicks(options: {
	app: DiffsApp;
	store: ReviewStore;
	loadFilesAt: (version: Version) => Promise<readonly ChangedFile[]>;
	notice: (text: string) => void;
	signal: AbortSignal;
}) {
	const { app, store, loadFilesAt, notice, signal } = options;
	const latest = app.versions[0];
	/** Ticks taken out of GitLab's storage, which it still shows until the page is opened again. */
	let removedIds: ReadonlySet<CodeReviewId> = new Set();

	/** Leaves out files that were unticked in another browser while GitLab still has the tick here. */
	const withoutUnticked = async (ticks: ReadonlyMap<FilePath, Version>) => {
		if (!(await store.hasOutdatedTicks())) return ticks;
		const { unticked } = await store.load();
		return new Map([...ticks].filter(([path]) => !unticked.has(path)));
	};

	/** Takes over ticks GitLab knows about and we don't, such as those from before the installation. */
	const importAll = async (latestFiles: readonly ChangedFile[]) => {
		const viewedIds = gitlabViewedIds(app, localStorage);
		const { logs } = await store.load();
		const versions = [{ version: latest, files: latestFiles }];
		const searchOlder = viewedIds.size > 0 && !(await store.isImported());
		let complete = true;
		if (searchOlder) {
			try {
				const older = app.versions.slice(1).map(async (version) => ({
					version,
					files: await loadFilesAt(version),
				}));
				versions.push(...(await Promise.all(older)));
			} catch (error) {
				signal.throwIfAborted();
				complete = false;
				notice(
					`Files you viewed before using this extension may be shown in full. Reload to try again. ${messageOf(error)}`,
				);
			}
		}
		const ticked = await withoutUnticked(
			versionsTickedInGitlab({ versions, viewedIds, logs }),
		);
		if (ticked.size > 0) {
			log.info(`Taking over ${ticked.size} files ticked in GitLab.`);
			await store.importTicks(ticked);
		}
		if (complete) await store.setImported();
	};

	/** Accepts ticks on the present content of files that we didn't see being made. */
	const importMissed = async (current: ReviewState): Promise<boolean> => {
		const viewedIds = gitlabViewedIds(app, localStorage);
		const inQuestion = current.files.filter(
			(s) => s.kind === "changed" && viewedIds.has(s.file.codeReviewId),
		);
		if (inQuestion.length === 0) return false;
		const { logs } = await store.load();
		const recordedShas = (s: FileState) => {
			const oldPath = s.kind === "changed" ? s.change.oldPath : s.file.newPath;
			const log = logs.get(s.file.newPath) ?? logs.get(oldPath) ?? [];
			return log.map((review) => review.headSha);
		};
		const needed = new Set(inQuestion.flatMap(recordedShas));
		const idsAt = new Map<CommitSha, readonly CodeReviewId[]>();
		try {
			await Promise.all(
				app.versions
					.filter((v) => needed.has(v.headSha))
					.map(async (v) => {
						const then = await loadFilesAt(v);
						idsAt.set(
							v.headSha,
							then.map((f) => f.codeReviewId),
						);
					}),
			);
		} catch (error) {
			signal.throwIfAborted();
			notice(
				`Some files you ticked in GitLab may be shown again. Reload to try again. ${messageOf(error)}`,
			);
			return false;
		}
		const found = ticksWeMissed({
			state: current,
			viewedIds,
			recordedIds: (s) => {
				const shas = recordedShas(s);
				if (!shas.every((sha) => idsAt.has(sha))) return undefined;
				return new Set(shas.flatMap((sha) => idsAt.get(sha) ?? []));
			},
		});
		const missed = await withoutUnticked(
			new Map(found.map((path) => [path, latest])),
		);
		if (missed.size === 0) return false;
		log.info(`Taking over ${missed.size} later ticks from GitLab.`);
		await store.importTicks(missed);
		return true;
	};

	/**
	 * Brings GitLab's ticks in line with progress from another browser. A tick on this page makes GitLab
	 * write its old ones again, so this is repeated until a page opens with the right ones.
	 */
	const update = async (state: ReviewState, isFirstLook: boolean) => {
		if (!(await store.hasOutdatedTicks())) return;
		const { unticked } = await store.load();
		const present = gitlabViewedIds(app, localStorage);
		const wanted = ticksForGitlab(state, present, unticked);
		removedIds = removedIds.union(present.difference(wanted));
		const differences = wanted.symmetricDifference(present).size;
		if (differences > 0) {
			log.info(`Corrected ${differences} of GitLab's own Viewed ticks.`);
			setGitlabViewedIds(app, localStorage, wanted);
		} else if (isFirstLook) await store.setTicksUpToDate();
	};

	return {
		importAll,
		importMissed,
		update,
		/** Ids of the contents GitLab shows as viewed on this page. */
		shownIds: () => gitlabViewedIds(app, localStorage).union(removedIds),
	};
}
