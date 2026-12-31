import {
	type FileState,
	type Finding,
	findingKey,
	type ReviewState,
	reviewState,
	ticksForGitlab,
	ticksWeMissed,
	versionsTickedInGitlab,
	versionsToCompare,
} from "./domain/file-states.ts";
import { isShorter, type Patches } from "./domain/patches.ts";
import { countOpenThreads } from "./domain/threads.ts";
import {
	type ChangedFile,
	CodeReviewId,
	type CommitSha,
	type DiffId,
	type FileHash,
	type FilePath,
	type Version,
} from "./domain/types.ts";
import {
	addNote,
	diffElement,
	diffList,
	fileSelector,
	hasKnownFiles,
	isParallel,
	linesIn,
	markTargetLines,
	observeAddedFiles,
	parseDiffFile,
	parseLines,
	treeRowSelector,
} from "./gitlab/diff-list.ts";
import {
	type DiffsApp,
	gitlabViewedIds,
	setGitlabViewedIds,
} from "./gitlab/diffs-app.ts";
import { DIFF_FILE } from "./gitlab/hooks.ts";
import type { MergeRequestPage } from "./gitlab/page.ts";
import {
	fetchChangedFiles,
	fetchDiffFile,
	fetchHead,
	fetchOpenThreads,
	fetchPatches,
	RequestError,
} from "./gitlab/requests.ts";
import { log } from "./log.ts";
import { CLASS, SHOW_TARGET_ATTRIBUTE, setPageState } from "./page-marks.ts";
import type { ReviewStore } from "./storage/reviews.ts";
import { createBar } from "./ui/bar.ts";
import { button, el, label, link, plural } from "./ui/elements.ts";
import { describeVersion } from "./ui/version.ts";

const FULL = "full";

/** By then GitLab has put at least one file on the page, unless it no longer works as expected. */
const FIRST_FILE_DEADLINE_MS = 15_000;

/** The review opens without details that would only refine it rather than waiting longer. */
const DETAILS_DEADLINE_MS = 10_000;

/** Which diff of a file should be on screen. */
const wantedDiff = (state: FileState) =>
	state.kind === "changed" ? state.since.headSha : FULL;

const messageOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

export type IncrementalView = Readonly<{
	/** Keeps a file in place although it was just ticked here. */
	keepInPlace(path: FilePath): void;
}>;

/** Turns GitLab's Changes page into the incremental one. */
export function startIncrementalView(options: {
	app: DiffsApp;
	page: MergeRequestPage;
	store: ReviewStore;
	changesUrl: string;
	signal: AbortSignal;
}): IncrementalView {
	const { app, page, store, changesUrl, signal } = options;
	const latest = app.versions[0];
	const bar = createBar();
	const hiding = el("style", "");
	const kept = new Set<FilePath>();
	const failed = new Map<FileHash, HTMLElement>();
	const changesSince = new Map<CommitSha, readonly ChangedFile[]>();
	const filesAt = new Map<CommitSha, readonly ChangedFile[]>();
	const findings = new Map<string, Finding>();
	const patches = new Map<DiffId, Patches>();
	/** Ticks taken out of GitLab's storage, which it still shows until the page is opened again. */
	let removedIds: ReadonlySet<CodeReviewId> = new Set();
	let isFirstLook = true;
	let files: readonly ChangedFile[] | undefined;
	let state: ReviewState | undefined;
	let openThreads: ReadonlyMap<FileHash, number> = new Map();
	let showHidden = false;
	let unknownPage = false;
	let refreshing: Promise<void> | undefined;
	let refreshAgain = false;

	const list = () => diffList(document);

	/** A version never changes, so its files are fetched once. */
	const loadFilesAt = async (version: Version) => {
		const known = filesAt.get(version.headSha);
		if (known) return known;
		const found = await fetchChangedFiles(app, { to: version.id }, signal);
		filesAt.set(version.headSha, found);
		return found;
	};

	const isUnchanged = (s: FileState) =>
		s.kind === "unchanged" && !kept.has(s.file.newPath);
	const needsAnswer = (s: FileState) =>
		isUnchanged(s) && openThreads.has(s.file.hash);
	const isHidden = (s: FileState) => isUnchanged(s) && !needsAnswer(s);

	const noteFor = (
		s: Extract<FileState, { kind: "changed" }>,
		element: HTMLElement,
		hiddenLines: number | undefined,
	): HTMLElement => {
		const note = el(
			"div",
			CLASS.fileNote,
			label(
				`Since ${describeVersion(s.since)}`,
				"Only what changed since you last viewed this file",
			),
		);
		if (hiddenLines) {
			const name = (action: string) => {
				toggle.textContent = action;
				toggle.setAttribute("aria-label", `${action} target branch lines`);
			};
			const toggle = button("", () => {
				const shown = element.toggleAttribute(SHOW_TARGET_ATTRIBUTE);
				name(shown ? "Hide" : "Show");
			});
			name("Show");
			note.append(
				label(
					plural(hiddenLines, "target branch line"),
					"Changed by updating the target branch, not by the author",
				),
				toggle,
			);
		} else if (s.rebased && hiddenLines === undefined) {
			note.append(
				label(
					"May include target branch changes",
					"The target branch was updated since you last viewed this file",
				),
			);
		}
		return note;
	};

	/** The lines of a diff, also when GitLab shows it collapsed. */
	const lengthOf = (element: HTMLElement, file: ChangedFile) => {
		const shown = linesIn(element).length;
		if (shown > 0) return shown;
		// Nothing on display can also mean that only whitespace changed.
		return app.showWhitespace ? file.changedLines : undefined;
	};

	/** The file's whole diff, if that is less to read than the changes since the last look. */
	const loadShorterDiff = async (
		s: Extract<FileState, { kind: "changed" }>,
		changes: number | undefined,
		options: { parallel: boolean; reviewId: CodeReviewId },
	) => {
		if (!isShorter(s.file.changedLines, changes)) return undefined;
		const { parallel, reviewId } = options;
		const html = await fetchDiffFile(
			app,
			{ to: latest.id, file: s.file, parallel },
			signal,
		).catch(() => undefined);
		signal.throwIfAborted();
		const parsed = html && parseDiffFile(html, { file: s.file, reviewId });
		if (!parsed || !isShorter(lengthOf(parsed.element, s.file), changes))
			return undefined;
		addNote(
			parsed.element,
			el(
				"div",
				CLASS.fileNote,
				label(
					"Full diff",
					`Shorter than the changes since ${describeVersion(s.since)}`,
				),
			),
		);
		return parsed;
	};

	const loadDiff = async (s: FileState, element: HTMLElement) => {
		const wanted = wantedDiff(s);
		const { hash } = s.file;
		failed.get(hash)?.remove();
		failed.delete(hash);
		element.dataset.girPending = wanted;
		try {
			const viewedIds = gitlabViewedIds(app, localStorage).union(removedIds);
			const source = s.kind === "changed" ? s.change : s.file;
			const parallel = isParallel(element);
			const html = await fetchDiffFile(
				app,
				{
					to: latest.id,
					file: source,
					parallel,
					...(s.kind === "changed" ? { since: s.since.headSha } : {}),
				},
				signal,
			);
			// A file can return to content that was ticked in GitLab long ago. It still needs a look.
			const reviewId =
				s.kind === "changed" && viewedIds.has(s.file.codeReviewId)
					? CodeReviewId.parse(
							`${s.file.codeReviewId}-${s.since.headSha.slice(0, 8)}`,
						)
					: s.file.codeReviewId;
			let parsed = parseDiffFile(html, { file: s.file, reviewId });
			if (!parsed)
				throw new Error("GitLab sent a diff this extension can't read.");
			if (s.kind === "changed") {
				const hiddenLines = s.findTargetLines
					? markTargetLines(parsed.element, s.findTargetLines)
					: undefined;
				addNote(parsed.element, noteFor(s, parsed.element, hiddenLines));
				const length = lengthOf(parsed.element, s.change);
				const changes = length && length - (hiddenLines ?? 0);
				parsed =
					(await loadShorterDiff(s, changes, { parallel, reviewId })) ?? parsed;
			}
			if (!element.isConnected || element.dataset.girPending !== wanted) return;
			parsed.element.dataset.girDiff = wanted;
			element.replaceWith(parsed.nodes);
		} catch (error) {
			if (signal.aborted || !element.isConnected) return;
			const box = el(
				"div",
				CLASS.fileFailed,
				el("strong", "", s.file.newPath),
				`could not be loaded. ${messageOf(error)}`,
				button("Retry", () => void loadDiff(s, element)),
			);
			box.setAttribute("role", "alert");
			failed.set(hash, box);
			log.warn(`A file's diff could not be loaded. ${messageOf(error)}`);
			element.before(box);
		}
	};

	const showThreadNote = (s: FileState, element: HTMLElement) => {
		const present = element.querySelector(`.${CLASS.threadNote}`);
		if (!needsAnswer(s)) {
			present?.remove();
			return;
		}
		if (present) return;
		const count = openThreads.get(s.file.hash) ?? 0;
		const note = el(
			"div",
			CLASS.fileNote,
			label("Unchanged", "No changes since you last viewed this file"),
			// GitLab leaves threads on lines that are gone out of the diff, but never out of Overview.
			link(plural(count, "open thread"), page.mrPath),
		);
		note.classList.add(CLASS.threadNote);
		addNote(element, note);
	};

	const applyToPage = () => {
		if (!state) return;
		const hidden = showHidden ? [] : state.files.filter(isHidden);
		const each = (selector: (hash: FileHash) => string) =>
			hidden.map(({ file }) => selector(file.hash)).join(",");
		// GitLab gives each row of its file tree a fixed position, so removing rows would leave gaps.
		const rule = hidden.length
			? `${each(fileSelector)}{display:none !important}
${each(treeRowSelector)}{opacity:0.4;pointer-events:none}`
			: "";
		if (hiding.textContent !== rule) hiding.textContent = rule;

		const container = list();
		if (!container) return;
		for (const s of state.files) {
			const element = diffElement(container, s.file.hash);
			if (!element) continue;
			showThreadNote(s, element);
			if (s.kind === "unchanged") continue;
			const wanted = wantedDiff(s);
			const current =
				element.dataset.girPending ?? element.dataset.girDiff ?? FULL;
			if (current !== wanted) void loadDiff(s, element);
		}
	};

	const showSummary = () => {
		if (!state) return;
		if (unknownPage) {
			bar.show({ kind: "unknown-page", changesUrl });
			return;
		}
		const count = (kind: FileState["kind"]) =>
			state?.files.filter((s) => s.kind === kind).length;
		bar.show({
			kind: "ready",
			newCount: (count("new") ?? 0) + (count("viewed-version-gone") ?? 0),
			changedCount: count("changed") ?? 0,
			threadCount: state.files.filter(needsAnswer).length,
			hiddenCount: state.files.filter(isHidden).length,
			hiddenByTargetCount: state.files.filter(
				(s) => isHidden(s) && s.kind === "unchanged" && s.onlyByTarget,
			).length,
			showHidden,
			sameAsTarget: state.sameAsTarget,
			onToggleHidden: () => {
				showHidden = !showHidden;
				applyToPage();
				showSummary();
			},
		});
	};

	/** Leaves out files that were unticked in another browser while GitLab still has the tick here. */
	const withoutUnticked = async (ticks: ReadonlyMap<FilePath, Version>) => {
		if (!(await store.hasOutdatedTicks())) return ticks;
		const { unticked } = await store.load();
		return new Map([...ticks].filter(([path]) => !unticked.has(path)));
	};

	/** Takes over ticks GitLab knows about and we don't, such as those from before the installation. */
	const importGitlabTicks = async (latestFiles: readonly ChangedFile[]) => {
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
				bar.notice(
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
	const importMissedTicks = async (current: ReviewState): Promise<boolean> => {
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
			bar.notice(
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
	const updateGitlabTicks = async () => {
		if (!state || !(await store.hasOutdatedTicks())) return;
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

	const checkPage = (final: boolean) => {
		const container = list();
		if (!state?.files.length || !container) return;
		if (!final && !container.querySelector(DIFF_FILE)) return;
		const hashes = new Set(state.files.map((s) => s.file.hash));
		const unknown = !hasKnownFiles(container, hashes);
		if (unknown === unknownPage) return;
		unknownPage = unknown;
		showSummary();
	};

	const loadOpenThreads = async () => {
		const deadline = AbortSignal.timeout(DETAILS_DEADLINE_MS);
		try {
			return await fetchOpenThreads(
				page.ref,
				AbortSignal.any([signal, deadline]),
			);
		} catch (error) {
			signal.throwIfAborted();
			bar.notice(
				`Open threads could not be checked, so unchanged files are hidden even if they have some. Reload to try again. ${deadline.aborted ? "GitLab took too long to answer." : messageOf(error)}`,
			);
			return [];
		}
	};

	/**
	 * Gets what is needed to tell the author's changes from the target branch's. Without it, files are
	 * shown that wouldn't have to be, each with a note, so a failure isn't worth a message.
	 */
	const loadPatches = async (current: ReviewState) => {
		const rebased = current.files.flatMap((s) =>
			s.kind === "changed" && s.rebased ? [s.since.id] : [],
		);
		if (rebased.length === 0) return;
		const missing = [...new Set([latest.id, ...rebased])].filter(
			(id) => !patches.has(id),
		);
		const deadline = AbortSignal.any([
			signal,
			AbortSignal.timeout(DETAILS_DEADLINE_MS),
		]);
		await Promise.all(
			missing.map(async (id) => {
				const found = await fetchPatches(page.ref, id, deadline).catch(
					(): Patches => new Map(),
				);
				patches.set(id, found);
			}),
		);
		signal.throwIfAborted();
	};

	/** If GitLab doesn't answer, the file stays on the page and loading its diff shows the error. */
	const askAboutFiles = async (current: ReviewState) => {
		await Promise.all(
			current.files.map(async (s) => {
				if (s.kind !== "changed" || !s.unconfirmed) return;
				const { headSha } = s.since;
				const finding = await fetchDiffFile(
					app,
					{ to: latest.id, since: headSha, file: s.change, parallel: false },
					signal,
				).then(
					(html): Finding => {
						const lines = parseLines(html);
						const fromTarget = s.findTargetLines?.(lines).size ?? 0;
						return lines.length > 0 && fromTarget === lines.length
							? "changed-by-target"
							: "changed";
					},
					(error: unknown): Finding | undefined =>
						error instanceof RequestError && error.status === 404
							? "unchanged"
							: undefined,
				);
				if (finding) findings.set(findingKey(s.file.newPath, headSha), finding);
			}),
		);
		signal.throwIfAborted();
	};

	const compute = async () => {
		if (!files) {
			const [changedFiles, threads] = await Promise.all([
				fetchChangedFiles(app, { to: latest.id }, signal),
				loadOpenThreads(),
			]);
			files = changedFiles;
			openThreads = countOpenThreads(files, threads);
		}
		const decide = async () => {
			const { logs, unreadable } = await store.load();
			await Promise.all(
				versionsToCompare(logs, app.versions, latest)
					.filter((v) => !changesSince.has(v.headSha))
					.map(async (v) => {
						const range = { to: latest.id, since: v.headSha };
						const [changed] = await Promise.all([
							fetchChangedFiles(app, range, signal),
							loadFilesAt(v),
						]);
						changesSince.set(v.headSha, changed);
					}),
			);
			const evaluate = () =>
				reviewState({
					files: files ?? [],
					logs,
					changes: changesSince,
					filesAt,
					findings,
					versions: app.versions,
					latest,
					patches,
				});
			await loadPatches(evaluate());
			await askAboutFiles(evaluate());
			return { result: evaluate(), unreadable };
		};

		if (!state) await importGitlabTicks(files);
		let { result, unreadable } = await decide();
		if (!state && (await importMissedTicks(result)))
			({ result, unreadable } = await decide());
		state = result;
		if (unreadable.length) {
			bar.notice(
				`The saved review progress of these files can't be read and was left untouched: ${unreadable.join(", ")}.`,
			);
		}
		const gone = result.files.filter((s) => s.kind === "viewed-version-gone");
		if (gone.length) {
			bar.notice(
				`The version you viewed is no longer available, so these files are shown in full: ${gone.map((s) => s.file.newPath).join(", ")}.`,
			);
		}
	};

	const refresh = (): Promise<void> => {
		if (refreshing) {
			refreshAgain = true;
			return refreshing;
		}
		refreshing = (async () => {
			do {
				refreshAgain = false;
				await compute();
			} while (refreshAgain);
			applyToPage();
			showSummary();
			checkPage(false);
			if (state) {
				const kinds = Object.groupBy(state.files, (s) => s.kind);
				const counts = Object.entries(kinds).map(
					([kind, found]) => `${found.length} ${kind}`,
				);
				log.info(
					`Files at version ${latest.number}: ${counts.join(", ") || "none"}.`,
				);
			}
			await updateGitlabTicks();
			isFirstLook = false;
			setPageState("ready");
		})()
			.catch((error: unknown) => {
				if (signal.aborted) return;
				if (state) {
					bar.notice(
						`Review progress could not be refreshed. ${messageOf(error)}`,
					);
					return;
				}
				setPageState("failed");
				bar.show({
					kind: "failed",
					message: messageOf(error),
					changesUrl,
					onRetry: start,
				});
			})
			.finally(() => {
				refreshing = undefined;
			});
		return refreshing;
	};

	const start = () => {
		setPageState("loading");
		bar.show({ kind: "loading" });
		void refresh();
	};

	const checkForNewVersion = async () => {
		if (document.visibilityState !== "visible") return;
		const head = await fetchHead(page.ref, signal).catch(() => undefined);
		if (head && head !== latest.headSha) {
			bar.notice(
				"A newer version was pushed.",
				button("Reload", () => location.reload()),
			);
		}
	};

	document.head.append(hiding);
	list()?.before(bar.element);
	// GitLab streams files in and rebuilds the list when the view settings change.
	const observer = observeAddedFiles(list(), () => {
		applyToPage();
		checkPage(false);
	});
	const deadline = setTimeout(() => checkPage(true), FIRST_FILE_DEADLINE_MS);
	const unsubscribe = store.subscribe(() => void refresh());
	document.addEventListener(
		"visibilitychange",
		() => void checkForNewVersion(),
		{ signal },
	);
	signal.addEventListener("abort", () => {
		clearTimeout(deadline);
		observer?.disconnect();
		unsubscribe();
		hiding.remove();
		bar.element.remove();
		setPageState(undefined);
	});
	start();

	return { keepInPlace: (path) => void kept.add(path) };
}
