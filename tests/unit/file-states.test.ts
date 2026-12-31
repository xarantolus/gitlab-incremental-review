import { describe, expect, it } from "vitest";
import {
	type ChangesSince,
	findingKey,
	reviewState,
	versionsTickedInGitlab,
	versionsToCompare,
} from "../../src/domain/file-states.ts";
import type { FilePatch } from "../../src/domain/patches.ts";
import type {
	ChangedFile,
	FilePath,
	ReviewLog,
	Version,
} from "../../src/domain/types.ts";
import { CodeReviewId } from "../../src/domain/types.ts";
import { file, path, review, sha, version } from "./support.ts";

const decide = (given: {
	files: ChangedFile[];
	logs?: Record<string, ReviewLog>;
	changes?: Record<number, ChangedFile[]>;
	/** Files at each version; by default the same as now. */
	filesAt?: Record<number, ChangedFile[]>;
	findings?: Parameters<typeof reviewState>[0]["findings"];
	versions?: Version[];
	patches?: Parameters<typeof reviewState>[0]["patches"];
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
		state: reviewState({
			files: given.files,
			logs,
			changes,
			filesAt: new Map(
				versions.map((v) => [
					v.headSha,
					given.filesAt?.[v.number] ?? given.files,
				]),
			),
			findings: given.findings ?? new Map(),
			versions,
			latest,
			patches: given.patches ?? new Map(),
		}),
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

	it("doesn't take a file for unchanged because GitLab's list leaves it out", () => {
		const now = file("a");
		const then = { ...now, codeReviewId: CodeReviewId.parse("e".repeat(40)) };
		const look = (finding?: "changed" | "unchanged") =>
			decide({
				files: [now],
				logs: { a: [review(1)] },
				changes: { 1: [] },
				filesAt: { 1: [then] },
				findings: new Map(
					finding ? [[findingKey(path("a"), sha(1)), finding]] : [],
				),
			}).state.files[0];
		expect(look()).toMatchObject({ kind: "changed", unconfirmed: true });
		expect(look("changed")).toMatchObject({
			kind: "changed",
			unconfirmed: false,
		});
		expect(look("unchanged")?.kind).toBe("unchanged");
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
		expect(state.sameAsTarget).toEqual([]);
	});

	it("forgets the old name once the renamed file was viewed itself", () => {
		const { state } = decide({
			files: [file("new-name")],
			logs: { "old-name": [review(1)], "new-name": [review(3)] },
			changes: { 1: [file("new-name", "old-name")] },
		});
		expect(state.files[0]?.kind).toBe("unchanged");
		expect(state.sameAsTarget).toEqual([]);
	});

	it("knows a renamed file's old name even when the viewed version is gone", () => {
		const { state } = decide({
			files: [file("new-name", "old-name")],
			logs: { "old-name": [review(9)] },
		});
		expect(state.sameAsTarget).toEqual([]);
	});

	it("lists a viewed file that no longer differs from the target branch", () => {
		const { state } = decide({
			files: [],
			logs: { a: [review(1)] },
			changes: { 1: [] },
		});
		expect(state.sameAsTarget).toEqual(["a"]);
	});

	it("shows a file in full when the viewed version is gone", () => {
		const { state } = decide({ files: [file("a")], logs: { a: [review(9)] } });
		expect(state.files[0]?.kind).toBe("viewed-version-gone");
	});

	describe("after the target branch moved", () => {
		const patch = (text: string): FilePatch => ({
			oldPath: path("a"),
			newPath: path("a"),
			oldMode: "100644",
			newMode: "100644",
			diff: `@@ -1 +1 @@\n-old\n+${text}\n`,
		});
		const stateWith = (before: string, now: string, versions?: Version[]) =>
			decide({
				files: [file("a")],
				logs: { a: [review(1)] },
				changes: { 1: [file("a")] },
				versions: versions ?? [version(3, 5), version(1, 0)],
				patches: new Map([
					[version(3).id, new Map([[path("a"), patch(now)]])],
					[version(1).id, new Map([[path("a"), patch(before)]])],
				]),
			}).state.files[0];

		it("hides a file the author left alone", () => {
			expect(stateWith("mine", "mine")).toMatchObject({
				kind: "unchanged",
				onlyByTarget: true,
			});
		});

		it("shows a file the author changed as well", () => {
			expect(stateWith("mine", "mine, fixed")?.kind).toBe("changed");
		});

		it("looks at the version that was viewed, not another with the same head", () => {
			const sameHead = { ...version(2, 5), headSha: sha(1) };
			const state = stateWith("mine", "mine", [
				version(3, 5),
				sameHead,
				version(1, 0),
			]);
			expect(state).toMatchObject({ kind: "unchanged", onlyByTarget: true });
		});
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

describe("ticks made in GitLab before the extension was used", () => {
	const at = (number: number, contents: Record<string, string>) => ({
		version: version(number),
		files: Object.entries(contents).map(([name, content]) => ({
			...file(name),
			codeReviewId: CodeReviewId.parse(content),
		})),
	});
	const find = (viewed: string[], logs: Record<string, ReviewLog> = {}) =>
		Object.fromEntries(
			[
				...versionsTickedInGitlab({
					versions: [
						at(3, { a: "a3", b: "b1" }),
						at(2, { a: "a2", b: "b1" }),
						at(1, { a: "a1", b: "b1", old: "old1" }),
					],
					viewedIds: new Set(viewed.map((id) => CodeReviewId.parse(id))),
					logs: new Map(Object.entries(logs).map(([p, log]) => [path(p), log])),
				}),
			].map(([p, v]) => [p, v.number]),
		);

	it("count from the version they were made at", () => {
		expect(find(["a1", "old1"])).toEqual({ a: 1, old: 1 });
	});

	it("count from the newest version with a ticked content", () => {
		expect(find(["a1", "a2", "b1"])).toEqual({ a: 2, b: 3 });
	});

	it("don't replace progress the extension recorded itself", () => {
		expect(find(["a2"], { a: [review(1)] })).toEqual({});
	});
});
