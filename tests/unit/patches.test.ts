import { expect, it } from "vitest";
import { type FilePatch, isSamePatch } from "../../src/domain/patches.ts";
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
