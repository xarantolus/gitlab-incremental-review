import {
	type ChangedState,
	type FileState,
	type Finding,
	findingKey,
	type ReviewState,
	reviewState,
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
import { messageOf } from "./errors.ts";
import {
	addNote,
	collapsedNoticeSelector,
	diffElement,
	diffList,
	fileSelector,
	hasKnownFiles,
	isCollapsedOnPurpose,
	isFullFile,
	isParallel,
	linesIn,
	markTargetLines,
	observeAddedFiles,
	parseDiffFile,
	parseLines,
	treeRowSelector,
} from "./gitlab/diff-list.ts";
import type { DiffsApp } from "./gitlab/diffs-app.ts";
import { DIFF_FILE } from "./gitlab/hooks.ts";
import type { MergeRequestPage } from "./gitlab/page.ts";
import {
	fetchChangedFiles,
	fetchDiffFile,
	fetchFileList,
	fetchHead,
	fetchOpenThreads,
	fetchPatches,
	RequestError,
} from "./gitlab/requests.ts";
import { createGitlabTicks } from "./gitlab-ticks.ts";
import { log } from "./log.ts";
import { CLASS, setPageState } from "./page-marks.ts";
import type { ReviewStore } from "./storage/reviews.ts";
import { createBar } from "./ui/bar.ts";
import { button, el } from "./ui/elements.ts";
import { changesNote, fullDiffNote, threadNote } from "./ui/notes.ts";

const FULL = "full";

/** By then GitLab has put at least one file on the page, unless it no longer works as expected. */
const FIRST_FILE_DEADLINE_MS = 15_000;

/** The review opens without details that would only refine it rather than waiting longer. */
const DETAILS_DEADLINE_MS = 10_000;

/** Which diff of a file should be on screen. */
const wantedDiff = (state: FileState) =>
	state.kind === "changed" ? state.since.headSha : FULL;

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
	let isFirstLook = true;
	let files: readonly ChangedFile[] | undefined;
	let collapsedNotice: string | undefined;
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

	const ticks = createGitlabTicks({
		app,
		store,
		loadFilesAt,
		notice: bar.notice,
		signal,
	});

	const isUnchanged = (s: FileState) =>
		s.kind === "unchanged" && !kept.has(s.file.newPath);
	const needsAnswer = (s: FileState) =>
		isUnchanged(s) && openThreads.has(s.file.hash);
	const isHidden = (s: FileState) => isUnchanged(s) && !needsAnswer(s);

	/** The lines of a diff, also when GitLab shows it collapsed. */
	const lengthOf = (element: HTMLElement, file: ChangedFile) => {
		const shown = linesIn(element).length;
		if (shown > 0) return shown;
		// Nothing on display can also mean that only whitespace changed.
		return app.showWhitespace ? file.changedLines : undefined;
	};

	/** The file's whole diff, if that is less to read than the changes since the last look. */
	const loadShorterDiff = async (
		s: ChangedState,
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
		addNote(parsed.element, fullDiffNote(s.since));
		return parsed;
	};

	const loadDiff = async (
		s: FileState,
		element: HTMLElement,
		full: boolean,
	) => {
		const wanted = wantedDiff(s);
		const { hash } = s.file;
		failed.get(hash)?.remove();
		failed.delete(hash);
		element.dataset.girPending = wanted;
		try {
			const viewedIds = ticks.shownIds();
			const source = s.kind === "changed" ? s.change : s.file;
			const parallel = isParallel(element);
			const html = await fetchDiffFile(
				app,
				{
					to: latest.id,
					file: source,
					parallel,
					full,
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
				const hiddenLines =
					s.findTargetLines && !full
						? markTargetLines(parsed.element, s.findTargetLines)
						: undefined;
				addNote(parsed.element, changesNote(s, parsed.element, hiddenLines));
				if (!full) {
					const length = lengthOf(parsed.element, s.change);
					const changes = length && length - (hiddenLines ?? 0);
					parsed =
						(await loadShorterDiff(s, changes, { parallel, reviewId })) ??
						parsed;
				}
			}
			if (!element.isConnected || element.dataset.girPending !== wanted) return;
			parsed.element.dataset.girDiff = wanted;
			const hadFocus = element.contains(document.activeElement);
			element.replaceWith(parsed.nodes);
			if (hadFocus)
				parsed.element.querySelector("button")?.focus({ preventScroll: true });
		} catch (error) {
			if (signal.aborted || !element.isConnected) return;
			const box = el(
				"div",
				CLASS.fileFailed,
				el("strong", "", s.file.newPath),
				`could not be loaded. ${messageOf(error)}`,
				button("Retry", () => void loadDiff(s, element, full)),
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
		addNote(element, threadNote(count, page.mrPath));
	};

	const applyToPage = () => {
		if (!state) return;
		const hidden = showHidden ? [] : state.files.filter(isHidden);
		const each = (selector: (hash: FileHash) => string) =>
			hidden.map(({ file }) => selector(file.hash)).join(",");
		const noticeRule = collapsedNotice
			? `${collapsedNoticeSelector(collapsedNotice)}{display:none !important}`
			: "";
		// GitLab gives each row of its file tree a fixed position, so removing rows would leave gaps.
		const fileRule = hidden.length
			? `${each(fileSelector)}{display:none !important}
${each(treeRowSelector)}{opacity:0.4;pointer-events:none}`
			: "";
		const rule = noticeRule + fileRule;
		if (hiding.textContent !== rule) hiding.textContent = rule;

		const container = list();
		if (!container) return;
		for (const s of state.files) {
			const element = diffElement(container, s.file.hash);
			if (!element) continue;
			showThreadNote(s, element);
			if (s.kind === "unchanged") continue;
			const ours = element.dataset.girPending ?? element.dataset.girDiff;
			if ((ours ?? FULL) === wantedDiff(s)) continue;
			// An old tick would make the file look viewed, so then our own diff replaces it.
			if (
				!ours &&
				isCollapsedOnPurpose(element, s.file) &&
				!ticks.shownIds().has(s.file.codeReviewId)
			)
				continue;
			void loadDiff(s, element, !ours && isFullFile(element));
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
			const [fileList, threads] = await Promise.all([
				fetchFileList(app, { to: latest.id }, signal),
				loadOpenThreads(),
			]);
			files = fileList.files;
			// Each collapsed file says so itself, and GitLab counts files that are hidden or open here.
			if (fileList.isComplete) collapsedNotice = fileList.downloadPath;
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

		if (!state) await ticks.importAll(files);
		let { result, unreadable } = await decide();
		if (!state && (await ticks.importMissed(result)))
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
			if (state) await ticks.update(state, isFirstLook);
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
