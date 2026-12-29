import type { FilePath } from "./types.ts";

/** What a merge request itself does to a file at one version, compared with its target branch. */
export type FilePatch = Readonly<{
	oldPath: FilePath;
	newPath: FilePath;
	oldMode: string;
	newMode: string;
	/** Undefined when GitLab left the text out, for example because it is too large. */
	diff: string | undefined;
}>;
export type Patches = ReadonlyMap<FilePath, FilePatch>;

// Line numbers move when the target branch adds or removes lines further up.
const withoutLineNumbers = (diff: string) =>
	diff.replace(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/gm, "@@");

/** Whether both are certainly the same change. Then all other differences come from the target. */
export function isSamePatch(
	before: FilePatch | undefined,
	after: FilePatch | undefined,
): boolean {
	if (!before?.diff?.startsWith("@@") || !after?.diff?.startsWith("@@"))
		return false;
	return (
		before.oldPath === after.oldPath &&
		before.newPath === after.newPath &&
		before.oldMode === after.oldMode &&
		before.newMode === after.newMode &&
		withoutLineNumbers(before.diff) === withoutLineNumbers(after.diff)
	);
}
