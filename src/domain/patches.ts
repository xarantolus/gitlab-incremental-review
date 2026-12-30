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

export type DiffLine = Readonly<
	| { kind: "added"; line: number; text: string }
	/** `line` counts in the older version; `after` is the line before it in the newer one. */
	| { kind: "removed"; line: number; after: number; text: string }
>;

function changedLines(diff: string): readonly DiffLine[] {
	const lines: DiffLine[] = [];
	let oldLine = 0;
	let newLine = 0;
	for (const row of diff.split("\n")) {
		const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)(,0)?/.exec(row);
		const text = row.slice(1);
		if (start) {
			oldLine = Number(start[1]);
			// Without lines of its own, a section names the line before it.
			newLine = Number(start[2]) + (start[3] ? 1 : 0);
		} else if (row.startsWith("+")) {
			lines.push({ kind: "added", line: newLine++, text });
		} else if (row.startsWith("-")) {
			lines.push({
				kind: "removed",
				line: oldLine++,
				after: newLine - 1,
				text,
			});
		} else if (row.startsWith(" ")) {
			oldLine++;
			newLine++;
		}
	}
	return lines;
}

/** Changed lines that follow each other directly, with nothing unchanged in between. */
function blocksOf(
	lines: readonly DiffLine[],
): readonly (readonly DiffLine[])[] {
	const blocks: DiffLine[][] = [];
	let end = -1;
	for (const line of lines) {
		const before = line.kind === "added" ? line.line - 1 : line.after;
		const current = blocks.at(-1);
		if (current && before === end) current.push(line);
		else blocks.push([line]);
		end = line.kind === "added" ? line.line : before;
	}
	return blocks;
}

/** Whether both add and remove the same lines, though perhaps in other places. */
export function hasSameLines(
	before: FilePatch | undefined,
	after: FilePatch | undefined,
): boolean {
	if (!before?.diff?.startsWith("@@") || !after?.diff?.startsWith("@@"))
		return false;
	const lines = (diff: string) =>
		JSON.stringify(changedLines(diff).map((l) => [l.kind, l.text]));
	return (
		before.oldMode === after.oldMode &&
		before.newMode === after.newMode &&
		lines(before.diff) === lines(after.diff)
	);
}

/** Whether the whole diff of a file is certainly shorter. Zero can also mean GitLab left lines out. */
export const isShorter = (
	whole: number | undefined,
	changes: number | undefined,
): boolean =>
	whole !== undefined && changes !== undefined && whole > 0 && whole < changes;

export type FindTargetLines = (
	lines: readonly DiffLine[],
) => ReadonlySet<DiffLine>;

/**
 * Finds the lines that differ between two versions only because of the target branch: they are not
 * part of what the merge request itself does. Lines next to one of the author's are left out, because
 * the author's can't be understood without them.
 */
export function targetLineFinder(
	before: FilePatch | undefined,
	after: FilePatch | undefined,
): FindTargetLines | undefined {
	if (!before?.diff?.startsWith("@@") || !after?.diff?.startsWith("@@"))
		return undefined;
	const then = changedLines(before.diff);
	const now = changedLines(after.diff);
	const addedThen = new Set(
		then.flatMap((l) => (l.kind === "added" ? l.line : [])),
	);
	const addedNow = new Set(
		now.flatMap((l) => (l.kind === "added" ? l.line : [])),
	);
	const texts = (lines: readonly DiffLine[]) =>
		new Set(lines.flatMap((l) => (l.kind === "removed" ? l.text.trim() : [])));
	const removedThen = texts(then);
	const removedNow = texts(now);
	// Both may have changed the same line, so that the texts differ but not the place.
	const removedPlaces = new Set(
		now.flatMap((l) => (l.kind === "removed" ? l.after : [])),
	);
	const isAuthors = (l: DiffLine) =>
		l.kind === "added"
			? // The author may also have put back a line they had removed.
				addedNow.has(l.line) || removedThen.has(l.text.trim())
			: addedThen.has(l.line) ||
				removedNow.has(l.text.trim()) ||
				removedPlaces.has(l.after);
	return (lines) =>
		new Set(
			blocksOf(lines)
				.filter((block) => !block.some(isAuthors))
				.flat(),
		);
}
