import { expect, it } from "vitest";
import { summarize } from "../../src/ui/bar.ts";

it("says how many files need a look, and why", () => {
	expect(summarize(12, 7)).toBe(
		"19 files to review: 7 changed since your last look, 12 not viewed yet.",
	);
	expect(summarize(0, 7)).toBe("7 files changed since your last look.");
	expect(summarize(1, 0)).toBe("1 file not viewed yet.");
	expect(summarize(0, 0)).toBe("Nothing changed since your last review.");
});
