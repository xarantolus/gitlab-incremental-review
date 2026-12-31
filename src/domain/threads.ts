import type { ChangedFile, FileHash, FilePath } from "./types.ts";

/** An unresolved review thread, with the paths its file had when GitLab last placed it. */
export type OpenThread = Readonly<{ oldPath: FilePath; newPath: FilePath }>;

export function countOpenThreads(
	files: readonly ChangedFile[],
	threads: readonly OpenThread[],
): ReadonlyMap<FileHash, number> {
	const counts = new Map<FileHash, number>();
	for (const thread of threads) {
		// A thread from before a rename in this merge request still knows the original path.
		const file =
			files.find((f) => f.newPath === thread.newPath) ??
			files.find((f) => f.oldPath === thread.oldPath);
		if (file) counts.set(file.hash, (counts.get(file.hash) ?? 0) + 1);
	}
	return counts;
}
