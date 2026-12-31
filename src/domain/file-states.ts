import {
	type FindTargetLines,
	hasSameLines,
	isSamePatch,
	type Patches,
	targetLineFinder,
} from "./patches.ts";
import { lastReview } from "./progress.ts";
import type {
	ChangedFile,
	CodeReviewId,
	CommitSha,
	DiffId,
	FilePath,
	ReviewLog,
	ReviewLogs,
	Version,
} from "./types.ts";

export type FileState = Readonly<{ file: ChangedFile }> &
	(
		| Readonly<{ kind: "new" }>
		| Readonly<{
				kind: "unchanged";
				/** The file did change, but only through its target branch. */
				onlyByTarget: boolean;
		  }>
		| Readonly<{
				kind: "changed";
				since: Version;
				change: ChangedFile;
				rebased: boolean;
				/** Undefined when the lines can't be told apart. */
				findTargetLines: FindTargetLines | undefined;
				/** GitLab must still be asked about this file alone; until then it is shown. */
				unconfirmed: boolean;
		  }>
		| Readonly<{ kind: "viewed-version-gone" }>
	);

export type ChangedState = Extract<FileState, { kind: "changed" }>;

export type ReviewState = Readonly<{
	files: readonly FileState[];
	/**
	 * Viewed files that no longer differ from the target branch. The commits may still change them, for
	 * example when the target branch got the same change.
	 */
	sameAsTarget: readonly FilePath[];
}>;

/** Files changed since a version, keyed by that version's head. */
export type ChangesSince = ReadonlyMap<CommitSha, readonly ChangedFile[]>;

/** What asking GitLab about a single file showed, by `findingKey`. */
export type Finding = "unchanged" | "changed-by-target" | "changed";
export type Findings = ReadonlyMap<string, Finding>;
export const findingKey = (path: FilePath, since: CommitSha) =>
	`${since} ${path}`;

/** The older versions whose changes must be known before `reviewState` can decide. */
export function versionsToCompare(
	logs: ReviewLogs,
	versions: readonly Version[],
	latest: Version,
): readonly Version[] {
	const viewed = new Set(
		[...logs.values()].map((log) => lastReview(log).headSha),
	);
	viewed.delete(latest.headSha);
	return [...viewed].flatMap(
		(sha) => versions.find((v) => v.headSha === sha) ?? [],
	);
}

export function reviewState(input: {
	files: readonly ChangedFile[];
	logs: ReviewLogs;
	/** GitLab cuts these off when very many files changed, so a file missing here proves nothing. */
	changes: ChangesSince;
	/** All files of the merge request at a version, keyed by its head. */
	filesAt: ReadonlyMap<CommitSha, readonly ChangedFile[]>;
	findings: Findings;
	versions: readonly Version[];
	latest: Version;
	/** Needed only for versions with another base than the latest; may be incomplete. */
	patches: ReadonlyMap<DiffId, Patches>;
}): ReviewState {
	const { files, logs, changes, filesAt, findings, versions, latest, patches } =
		input;
	const renamedTo = (path: FilePath, log: ReviewLog, newPath?: FilePath) =>
		changes
			.get(lastReview(log).headSha)
			?.some(
				(c) =>
					c.oldPath === path &&
					c.newPath !== path &&
					(newPath === undefined || c.newPath === newPath),
			) ?? false;

	const findLog = (file: ChangedFile): ReviewLog | undefined =>
		logs.get(file.newPath) ??
		[...logs].find(([path, log]) => renamedTo(path, log, file.newPath))?.[1];

	const states = files.map((file): FileState => {
		const log = findLog(file);
		if (!log) return { kind: "new", file };
		const unchanged = { kind: "unchanged", file, onlyByTarget: false } as const;
		const { headSha, diffId } = lastReview(log);
		if (headSha === latest.headSha) return unchanged;
		// Moving the target branch can give the same head another version with another base.
		const since =
			versions.find((v) => v.id === diffId) ??
			versions.find((v) => v.headSha === headSha);
		const changed = changes.get(headSha);
		if (!since || !changed) return { kind: "viewed-version-gone", file };
		const change = changed.find((c) => c.newPath === file.newPath);
		const sameContent = filesAt
			.get(headSha)
			?.some(
				(f) =>
					f.newPath === file.newPath && f.codeReviewId === file.codeReviewId,
			);
		if (!change && sameContent) return unchanged;
		const rebased = since.baseSha !== latest.baseSha;
		const patchAt = (version: Version) =>
			patches.get(version.id)?.get(file.newPath);
		if (rebased && isSamePatch(patchAt(since), patchAt(latest)))
			return { ...unchanged, onlyByTarget: change !== undefined };
		const finding = findings.get(findingKey(file.newPath, headSha));
		if (finding === "unchanged") return unchanged;
		if (finding === "changed-by-target")
			return { ...unchanged, onlyByTarget: true };
		const before = patches.get(since.id)?.get(change?.oldPath ?? file.newPath);
		const after = patchAt(latest);
		return {
			kind: "changed",
			file,
			since,
			change: change ?? {
				...file,
				oldPath: file.newPath,
				changedLines: undefined,
			},
			rebased,
			findTargetLines: rebased ? targetLineFinder(before, after) : undefined,
			unconfirmed:
				!finding && (!change || (rebased && hasSameLines(before, after))),
		};
	});

	const current = new Set(files.flatMap((f) => [f.newPath, f.oldPath]));
	return {
		files: states,
		sameAsTarget: [...logs]
			.filter(([path, log]) => !current.has(path) && !renamedTo(path, log))
			.map(([path]) => path),
	};
}

/**
 * Finds the version each file was ticked at in GitLab itself, which only remembers ids of file
 * contents. Files that already have a log are left alone.
 */
export function versionsTickedInGitlab(input: {
	/** Newest first. */
	versions: readonly Readonly<{
		version: Version;
		files: readonly ChangedFile[];
	}>[];
	viewedIds: ReadonlySet<CodeReviewId>;
	logs: ReviewLogs;
}): ReadonlyMap<FilePath, Version> {
	const ticked = new Map<FilePath, Version>();
	for (const { version, files } of input.versions) {
		for (const { newPath, codeReviewId } of files) {
			if (!input.viewedIds.has(codeReviewId)) continue;
			if (input.logs.has(newPath) || ticked.has(newPath)) continue;
			ticked.set(newPath, version);
		}
	}
	return ticked;
}

/**
 * Changed files whose present content is ticked in GitLab, although we never recorded that: the tick
 * was made on a single commit's page, or while the extension was off. If a version we did record had
 * the same content, the tick may be from back then, and the file still needs a look.
 */
export function ticksWeMissed(input: {
	state: ReviewState;
	viewedIds: ReadonlySet<CodeReviewId>;
	/** Ids of the contents at the versions recorded for a file; undefined if one isn't known. */
	recordedIds: (file: FileState) => ReadonlySet<CodeReviewId> | undefined;
}): readonly FilePath[] {
	return input.state.files.flatMap((s) => {
		const id = s.file.codeReviewId;
		if (s.kind !== "changed" || !input.viewedIds.has(id)) return [];
		const recorded = input.recordedIds(s);
		return recorded && !recorded.has(id) ? [s.file.newPath] : [];
	});
}

/** GitLab's ticks as they should be after progress came from another browser. */
export function ticksForGitlab(
	state: ReviewState,
	viewedIds: ReadonlySet<CodeReviewId>,
	unticked: ReadonlySet<FilePath>,
): ReadonlySet<CodeReviewId> {
	const ids = new Set(viewedIds);
	for (const s of state.files) {
		if (s.kind === "unchanged") {
			if (!s.onlyByTarget) ids.add(s.file.codeReviewId);
		} else if (unticked.has(s.file.newPath)) {
			ids.delete(s.file.codeReviewId);
		}
	}
	return ids;
}
