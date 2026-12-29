import { describe, expect, it } from "vitest";
import {
	type ChangesSince,
	reviewState,
	versionsToCompare,
} from "../../src/domain/file-states.ts";
import type {
	ChangedFile,
	FilePath,
	ReviewLog,
	Version,
} from "../../src/domain/types.ts";
import { file, path, review, sha, version } from "./support.ts";

const decide = (given: {
	files: ChangedFile[];
	logs?: Record<string, ReviewLog>;
	changes?: Record<number, ChangedFile[]>;
	versions?: Version[];
}) => {
	const versions = given.versions ?? [version(3), version(2), version(1)];
	const [latest] = versions;
	if (!latest) throw new Error("no versions");
	const logs = new Map<FilePath, ReviewLog>(
		Object.entries(given.logs ?? {}).map(([p, log]) => [path(p), log]),
	);
	const changes: ChangesSince = new Map(
		Object.entries(given.changes ?? {}).map(([n, files]) => [
			sha(Number(n)),
			files,
		]),
	);
	return {
		state: reviewState({ files: given.files, logs, changes, versions, latest }),
		compared: versionsToCompare(logs, versions, latest).map((v) => v.number),
	};
};

describe("what the reviewer sees for a file", () => {
	it("shows a file in full when it was never viewed", () => {
		expect(decide({ files: [file("a")] }).state.files[0]?.kind).toBe("new");
	});

	it("hides a file viewed at the latest version without asking GitLab", () => {
		const { state, compared } = decide({
			files: [file("a")],
			logs: { a: [review(3)] },
		});
		expect(state.files[0]?.kind).toBe("unchanged");
		expect(compared).toEqual([]);
	});

	it("hides a file that did not change since it was viewed", () => {
		const { state } = decide({
			files: [file("a"), file("b")],
			logs: { a: [review(1)] },
			changes: { 1: [file("b")] },
		});
		expect(state.files.map((s) => s.kind)).toEqual(["unchanged", "new"]);
	});

	it("starts each file at the version it was last viewed at", () => {
		const { state, compared } = decide({
			files: [file("a"), file("b")],
			logs: { a: [review(1), review(2)], b: [review(1)] },
			changes: { 1: [file("a"), file("b")], 2: [file("a")] },
		});
		expect(state.files).toMatchObject([
			{ kind: "changed", since: { number: 2 } },
			{ kind: "changed", since: { number: 1 } },
		]);
		expect(compared.sort()).toEqual([1, 2]);
	});

	it("follows a file renamed since it was viewed", () => {
		const { state } = decide({
			files: [file("new-name", "target-name")],
			logs: { "old-name": [review(1)] },
			changes: { 1: [file("new-name", "old-name")] },
		});
		expect(state.files[0]).toMatchObject({
			kind: "changed",
			change: { oldPath: "old-name", newPath: "new-name" },
		});
		expect(state.noLongerChanged).toEqual([]);
	});

	it("forgets the old name once the renamed file was viewed itself", () => {
		const { state } = decide({
			files: [file("new-name")],
			logs: { "old-name": [review(1)], "new-name": [review(3)] },
			changes: { 1: [file("new-name", "old-name")] },
		});
		expect(state.files[0]?.kind).toBe("unchanged");
		expect(state.noLongerChanged).toEqual([]);
	});

	it("lists a viewed file that the merge request no longer changes", () => {
		const { state } = decide({
			files: [],
			logs: { a: [review(1)] },
			changes: { 1: [] },
		});
		expect(state.noLongerChanged).toEqual(["a"]);
	});

	it("shows a file in full when the viewed version is gone", () => {
		const { state } = decide({ files: [file("a")], logs: { a: [review(9)] } });
		expect(state.files[0]?.kind).toBe("viewed-version-gone");
	});

	it("says when the target branch moved in between", () => {
		const { state } = decide({
			files: [file("a")],
			logs: { a: [review(1)] },
			changes: { 1: [file("a")] },
			versions: [version(3, 5), version(1, 0)],
		});
		expect(state.files[0]).toMatchObject({ kind: "changed", rebased: true });
	});
});
