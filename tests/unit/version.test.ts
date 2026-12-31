import { expect, it } from "vitest";
import { describeVersion } from "../../src/ui/version.ts";
import { version } from "./support.ts";

const newYear = new Date(2030, 0, 1, 0, 30);
const spring = new Date(2030, 4, 1, 12);

it.each([
	[new Date(2030, 4, 1, 9, 4), spring, "09:04 today (version 3)"],
	[new Date(2030, 3, 30, 0, 0), spring, "00:00 yesterday (version 3)"],
	[new Date(2030, 3, 29, 23, 59), spring, "29 Apr, 23:59 (version 3)"],
	[new Date(2029, 11, 31, 23, 50), newYear, "23:50 yesterday (version 3)"],
	[new Date(2029, 11, 30, 21, 24), newYear, "30 Dec 2029, 21:24 (version 3)"],
	[undefined, spring, "version 3"],
])("names a version pushed at %s", (pushedAt, now, expected) => {
	expect(describeVersion({ ...version(3), pushedAt }, now)).toBe(expected);
});
