import type { CommitSha, DiffId, FilePath, ReviewLogs } from "./types.ts";

/** What other browsers need to know about a merge request: the version each file was last viewed at. */
export type SharedProgress = readonly Readonly<{
	headSha: CommitSha;
	diffId: DiffId;
	files: readonly FilePath[];
}>[];

export function toShared(logs: ReviewLogs): SharedProgress {
	const versions = new Map<
		string,
		{ headSha: CommitSha; diffId: DiffId; files: FilePath[] }
	>();
	for (const [path, log] of logs) {
		const { headSha, diffId } = log.at(-1) ?? log[0];
		const key = `${diffId} ${headSha}`;
		const version = versions.get(key) ?? { headSha, diffId, files: [] };
		version.files.push(path);
		versions.set(key, version);
	}
	return [...versions.values()];
}

/**
 * The logs after taking over newer progress from another browser. With `replace`, files it doesn't
 * mention count as unticked. Otherwise nothing viewed here is lost.
 */
export function takeOver(input: {
	logs: ReviewLogs;
	shared: SharedProgress;
	viewedAt: string;
	replace: boolean;
}): ReviewLogs {
	const { logs, shared, viewedAt, replace } = input;
	const result = new Map(replace ? [] : logs);
	for (const { headSha, diffId, files } of shared) {
		for (const path of files) {
			const log = logs.get(path);
			const last = log?.at(-1);
			const isSame = last?.diffId === diffId && last.headSha === headSha;
			if (log && (isSame || (!replace && last && last.diffId > diffId))) {
				result.set(path, log);
				continue;
			}
			const [first, ...rest] = (log ?? []).filter((r) => r.diffId < diffId);
			const review = { headSha, diffId, viewedAt };
			result.set(path, first ? [first, ...rest, review] : [review]);
		}
	}
	return result;
}
