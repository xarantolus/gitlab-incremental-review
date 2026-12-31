import { expect, it } from "vitest";
import { countOpenThreads } from "../../src/domain/threads.ts";
import { file, path } from "./support.ts";

const thread = (newPath: string, oldPath = newPath) => ({
	newPath: path(newPath),
	oldPath: path(oldPath),
});

it("counts open threads per file, also when the file was renamed since", () => {
	const kept = file("kept.ts");
	const renamed = file("new.ts", "old.ts");
	const counts = countOpenThreads(
		[kept, renamed, file("quiet.ts")],
		[
			thread("kept.ts"),
			thread("kept.ts"),
			thread("between.ts", "old.ts"),
			thread("no-longer-changed.ts"),
		],
	);
	expect([...counts]).toEqual([
		[kept.hash, 2],
		[renamed.hash, 1],
	]);
});
