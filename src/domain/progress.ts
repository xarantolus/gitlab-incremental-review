import type {
	CommitSha,
	DiffId,
	FilePath,
	ReviewLog,
	ReviewLogs,
} from "./types.ts";

export type ViewedVersion = Readonly<{ headSha: CommitSha; diffId: DiffId }>;

/** What browsers tell each other about a file. */
export type FileProgress = Readonly<{
	/** When the user last ticked or unticked it, or 0 if that isn't known. */
	time: number;
}> &
	(
		| Readonly<{ kind: "viewed"; version: ViewedVersion }>
		/** An untick brings back the version viewed before, if any. */
		| Readonly<{ kind: "unticked"; version: ViewedVersion | undefined }>
	);
export type Progress = ReadonlyMap<FilePath, FileProgress>;

export const lastReview = (log: ReviewLog) => log.at(-1) ?? log[0];
export const viewedTime = (log: ReviewLog) =>
	Date.parse(lastReview(log).viewedAt);

/** `unticked` holds when files were last unticked. */
export function progressOf(
	logs: ReviewLogs,
	unticked: ReadonlyMap<FilePath, number>,
): Progress {
	const progress = new Map<FilePath, FileProgress>();
	for (const [path, time] of unticked)
		progress.set(path, { kind: "unticked", time, version: undefined });
	for (const [path, log] of logs) {
		const { headSha, diffId } = lastReview(log);
		const viewedAt = viewedTime(log);
		const untickedAt = unticked.get(path);
		const isUnticked = untickedAt !== undefined && untickedAt >= viewedAt;
		progress.set(path, {
			kind: isUnticked ? "unticked" : "viewed",
			time: isUnticked ? untickedAt : viewedAt,
			version: { headSha, diffId },
		});
	}
	return progress;
}

const isSameFile = (a: FileProgress | undefined, b: FileProgress | undefined) =>
	a?.time === b?.time &&
	a?.kind === b?.kind &&
	a?.version?.diffId === b?.version?.diffId &&
	a?.version?.headSha === b?.version?.headSha;

/** Of two ticks, the one of the newer version wins. Otherwise the later click does. */
function newer(a: FileProgress, b: FileProgress): FileProgress {
	const [idA, idB] = [a.version?.diffId ?? 0, b.version?.diffId ?? 0];
	if (a.kind === "viewed" && b.kind === "viewed" && idA !== idB)
		return idA > idB ? a : b;
	if (a.kind !== b.kind && (a.time === b.time || !a.time || !b.time))
		return a.kind === "unticked" ? a : b;
	if (a.time !== b.time) return a.time > b.time ? a : b;
	return idA >= idB ? a : b;
}

export function merge(a: Progress, b: Progress): Progress {
	const merged = new Map(a);
	for (const [path, theirs] of b) {
		const ours = a.get(path);
		merged.set(path, ours ? newer(ours, theirs) : theirs);
	}
	return merged;
}

export const isSame = (a: Progress, b: Progress) =>
	a.size === b.size && [...a].every(([path, f]) => isSameFile(f, b.get(path)));

export type LocalChange = Readonly<{
	path: FilePath;
	/** Undefined removes the file's log. */
	log: ReviewLog | undefined;
	untickedAt: number | undefined;
	/** Whether another version counts as viewed than before. */
	isVisible: boolean;
}>;

/** What to store so that this browser has the merged progress. */
export function changesFor(
	logs: ReviewLogs,
	ours: Progress,
	merged: Progress,
): readonly LocalChange[] {
	return [...merged].flatMap(([path, file]): LocalChange[] => {
		const { kind, time, version } = file;
		const before = ours.get(path);
		if (isSameFile(before, file)) return [];
		if (!version) {
			const isVisible = before?.version !== undefined;
			return [{ path, log: undefined, untickedAt: time, isVisible }];
		}
		const known = before?.version?.diffId ?? 0;
		const [first, ...rest] = (logs.get(path) ?? []).filter(
			(r) => r.diffId < version.diffId,
		);
		const review = { ...version, viewedAt: new Date(time).toISOString() };
		return [
			{
				path,
				log: first ? [first, ...rest, review] : [review],
				untickedAt: kind === "unticked" ? time : undefined,
				isVisible: known !== version.diffId,
			},
		];
	});
}
