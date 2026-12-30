import { expect, it } from "vitest";
import {
	type DiffLine,
	type FilePatch,
	hasSameLines,
	isSamePatch,
	isShorter,
	targetLineFinder,
} from "../../src/domain/patches.ts";
import { path } from "./support.ts";

const patch = (diff: string | undefined, more: Partial<FilePatch> = {}) => ({
	oldPath: path("a"),
	newPath: path("a"),
	oldMode: "100644",
	newMode: "100644",
	diff,
	...more,
});
const before = patch("@@ -38,3 +38,3 @@ total()\n keep\n-old\n+new\n");

it("recognises the same change when the target branch moved it", () => {
	const moved = patch("@@ -52,3 +52,3 @@ total()\n keep\n-old\n+new\n");
	expect(isSamePatch(before, moved)).toBe(true);
});

it.each([
	[
		"another added line",
		patch("@@ -38,3 +38,3 @@ total()\n keep\n-old\n+newer\n"),
	],
	[
		"other lines around it",
		patch("@@ -38,3 +38,3 @@ total()\n kept\n-old\n+new\n"),
	],
	["one more change", patch(`${before.diff}@@ -90 +90 @@\n-x\n+y\n`)],
	["another file mode", patch(before.diff, { newMode: "100755" })],
	["another name", patch(before.diff, { oldPath: path("b") })],
	["text GitLab left out", patch(undefined)],
	["no patch at all", undefined],
])("doesn't call it the same with %s", (_, after) => {
	expect(isSamePatch(before, after)).toBe(false);
});

it("never compares what has no text", () => {
	const binary = patch("Binary files a/a and b/a differ\n");
	expect(isSamePatch(binary, binary)).toBe(false);
	expect(isSamePatch(patch(""), patch(""))).toBe(false);
	expect(isSamePatch(patch(undefined), patch(undefined))).toBe(false);
});

const added = (line: number, text: string): DiffLine => ({
	kind: "added",
	line,
	text,
});
const removed = (line: number, after: number, text: string): DiffLine => ({
	kind: "removed",
	line,
	after,
	text,
});
const hiddenOf = (then: string, now: string, lines: DiffLine[]) =>
	[...(targetLineFinder(patch(then), patch(now))?.(lines) ?? [])].map(
		(l) => l.text,
	);

it.each<[string, string, string, DiffLine[], string[]]>([
	[
		"hides what isn't part of the merge request's own change",
		"@@ -9 +9 @@\n-old\n+mine\n",
		"@@ -9 +10,2 @@\n-old\n+mine\n+fix\n",
		[removed(1, 0, "a"), added(1, "b"), added(2, "c"), added(11, "fix")],
		["a", "b", "c"],
	],
	[
		"shows a line the author dropped again",
		"@@ -8,0 +9 @@\n+mine\n",
		"@@ -1 +1 @@\n-x\n+y\n",
		[removed(9, 8, "mine")],
		[],
	],
	[
		"shows a line the author put back",
		"@@ -9 +8,0 @@\n-old\n",
		"@@ -1 +1 @@\n-x\n+y\n",
		[added(9, "old")],
		[],
	],
	[
		"shows a line the author removed after the target branch rewrote it",
		"@@ -1 +1 @@\n-x\n+y\n",
		"@@ -5 +4,0 @@\n-rewritten\n",
		[removed(5, 4, "original")],
		[],
	],
	[
		"shows what the author's line replaced, whoever wrote it",
		"@@ -9 +9 @@\n-x\n+mine\n",
		"@@ -1 +1 @@\n-x\n+y\n",
		[removed(9, 8, "mine"), added(9, "theirs"), added(20, "far away")],
		["far away"],
	],
])("%s", (_, then, now, lines, hidden) => {
	expect(hiddenOf(then, now, lines)).toEqual(hidden);
});

it("can't tell lines apart without the text of both patches", () => {
	expect(targetLineFinder(before, patch(undefined))).toBeUndefined();
	expect(targetLineFinder(undefined, before)).toBeUndefined();
});

it("knows the same lines in other surroundings", () => {
	const elsewhere = patch("@@ -5,2 +5,2 @@\n-old\n+new\n other\n");
	expect(hasSameLines(before, elsewhere)).toBe(true);
	expect(hasSameLines(before, patch("@@ -5 +5 @@\n-old\n+newer\n"))).toBe(
		false,
	);
});

it.each([
	[2, 3, true],
	[3, 3, false],
	[4, 3, false],
	// GitLab also says 0 when it left the lines out.
	[0, 3, false],
	[undefined, 3, false],
	[2, undefined, false],
])(
	"a whole diff of %s lines against %s changed ones",
	(whole, changes, shorter) => {
		expect(isShorter(whole, changes)).toBe(shorter);
	},
);
