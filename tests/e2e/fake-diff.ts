type Line = Readonly<{
	kind: "added" | "removed" | "same";
	old: number;
	new: number;
	text: string;
}>;

const CONTEXT = 1;

const linesOf = (text: string | undefined) => text?.split("\n") ?? [];

/** Compares two texts line by line, like `git diff` with one line around each change. */
export function diffSections(
	before: string | undefined,
	after: string | undefined,
): readonly (readonly Line[])[] {
	const a = linesOf(before);
	const b = linesOf(after);
	const common = (i: number, j: number): number => {
		if (i >= a.length || j >= b.length) return 0;
		return a[i] === b[j]
			? 1 + common(i + 1, j + 1)
			: Math.max(common(i + 1, j), common(i, j + 1));
	};
	const lines: Line[] = [];
	for (let i = 0, j = 0; i < a.length || j < b.length; ) {
		const at = { old: i + 1, new: j + 1 };
		if (i < a.length && j < b.length && a[i] === b[j]) {
			lines.push({ kind: "same", ...at, text: a[i++] ?? "" });
			j++;
		} else if (i < a.length && common(i + 1, j) >= common(i, j + 1)) {
			lines.push({ kind: "removed", ...at, text: a[i++] ?? "" });
		} else {
			lines.push({ kind: "added", ...at, text: b[j++] ?? "" });
		}
	}
	const sections: Line[][] = [];
	let last = Number.NEGATIVE_INFINITY;
	lines.forEach((line, index) => {
		const near = lines
			.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1)
			.some((l) => l.kind !== "same");
		if (!near) return;
		if (index === last + 1) sections.at(-1)?.push(line);
		else sections.push([line]);
		last = index;
	});
	return sections;
}

const MARK = { added: "+", removed: "-", same: " " } as const;

export const patchText = (sections: ReturnType<typeof diffSections>) =>
	sections
		.map((lines) => {
			const count = (skip: Line["kind"]) =>
				lines.filter((l) => l.kind !== skip).length;
			const olds = count("added");
			const news = count("removed");
			const [first] = lines;
			const start = (line: number, size: number) =>
				`${size ? line : line - 1},${size}`;
			return `@@ -${start(first?.old ?? 1, olds)} +${start(first?.new ?? 1, news)} @@\n${lines
				.map((l) => `${MARK[l.kind]}${l.text}\n`)
				.join("")}`;
		})
		.join("");

/** The rows GitLab shows for these lines when both versions are in one column. */
export const diffTable = (sections: ReturnType<typeof diffSections>) => {
	const number = (line: Line, position: "old" | "new") => {
		const change = line.kind === "same" ? "" : ` data-change="${line.kind}"`;
		const empty = line.kind === (position === "old" ? "added" : "removed");
		return `<td${change} data-position="${position}">${empty ? "" : `<a data-line-number="${line[position]}"></a>`}</td>`;
	};
	const row = (line: Line) =>
		`<tr data-hunk-lines>${number(line, "old")}${number(line, "new")}<td${line.kind === "same" ? "" : ` data-change="${line.kind}"`}><pre>${line.text}</pre></td></tr>`;
	return `<table><tbody>${sections
		.map(
			(lines) =>
				`<tr data-hunk-header><td colspan="3">…</td></tr>${lines.map(row).join("")}`,
		)
		.join("")}</tbody></table>`;
};
