import { z } from "zod/mini";
import type { DiffLine, FindTargetLines } from "../domain/patches.ts";
import {
	type ChangedFile,
	type CodeReviewId,
	CommitSha,
	type FileHash,
	FilePath,
} from "../domain/types.ts";
import { CLASS } from "../page-marks.ts";
import {
	ADDED_CELL,
	ANY_VIEWED_CHECKBOX,
	DIFF_FILE,
	DIFFS_APP,
	DIFFS_LIST,
	FILE_HEADER,
	FILE_MENU_ITEMS,
	GENERATED_FILES_HELP,
	HUNK_HEADER,
	LINE_NUMBER,
	NEW_POSITION_CELL,
	REMOVED_CELL,
	SHOW_CHANGES_BUTTON,
	VIEWED_ATTRIBUTE,
	VIEWED_CHECKBOX,
} from "./hooks.ts";

const FileData = z.object({
	viewer: z._default(z.string(), ""),
	new_path: FilePath,
	diff_refs: z.object({ head_sha: CommitSha }),
});

function fileData(element: HTMLElement) {
	try {
		return FileData.safeParse(JSON.parse(element.dataset.fileData ?? "null"))
			.data;
	} catch {
		return undefined;
	}
}

export const diffList = (doc: Document) =>
	doc.querySelector<HTMLElement>(DIFFS_LIST);

export const fileSelector = (hash: FileHash) => `${DIFF_FILE}[id="${hash}"]`;
export const treeRowSelector = (hash: FileHash) => `[data-file-row="${hash}"]`;

export const diffElement = (list: HTMLElement, hash: FileHash) =>
	list.querySelector<HTMLElement>(fileSelector(hash));

export const isParallel = (element: HTMLElement) =>
	fileData(element)?.viewer.includes("parallel") ?? false;

const MenuItem = z.object({
	extraAttrs: z.object({ "data-full": z.literal(true) }),
});

/** Whether GitLab shows the whole file, because the user chose that in the file's menu. */
export function isFullFile(element: HTMLElement): boolean {
	try {
		const raw = element.querySelector(FILE_MENU_ITEMS)?.textContent;
		const items = z.array(z.unknown()).safeParse(JSON.parse(raw ?? "[]")).data;
		return items?.some((item) => MenuItem.safeParse(item).success) ?? false;
	} catch {
		return false;
	}
}

/** Whether GitLab keeps a file closed for what it is, not because the merge request is large. */
export const isCollapsedOnPurpose = (element: HTMLElement, file: ChangedFile) =>
	element.querySelector(SHOW_CHANGES_BUTTON) !== null &&
	(file.deleted || element.querySelector(GENERATED_FILES_HELP) !== null);

/** GitLab's notice that it collapsed files, which offers the whole diff as a download. */
export const collapsedNoticeSelector = (downloadPath: string) =>
	`${DIFFS_APP} .gl-alert:has(a[href="${CSS.escape(downloadPath)}"])`;

/** Puts a note under the file's header, where it stays visible while the file is collapsed. */
export function addNote(element: HTMLElement, note: HTMLElement): void {
	element.querySelector(FILE_HEADER)?.after(note);
}

function parseHtml(html: string): DocumentFragment {
	const template = document.createElement("template");
	template.innerHTML = html;
	return template.content;
}

/** Turns GitLab's HTML for one file into nodes. */
export function parseDiffFile(
	html: string,
	options: Readonly<{
		file: ChangedFile;
		reviewId: CodeReviewId;
	}>,
): Readonly<{ element: HTMLElement; nodes: DocumentFragment }> | undefined {
	const nodes = document.importNode(parseHtml(html), true);
	const element = nodes.querySelector(DIFF_FILE);
	if (!element || element.id !== options.file.hash) return undefined;
	element.dataset.codeReviewId = options.reviewId;
	const data: unknown = JSON.parse(element.dataset.fileData ?? "{}");
	element.dataset.fileData = JSON.stringify({
		...z.record(z.string(), z.unknown()).parse(data),
		code_review_id: options.reviewId,
	});
	return { element, nodes };
}

type Row = Readonly<{ row: Element; lines: readonly DiffLine[] }>;

/** The rows of a diff in either view, with the lines each adds or removes. */
function readRows(root: ParentNode): readonly Row[] {
	const rows = [...root.querySelectorAll("tr")];
	const numberIn = (row: Element, cell: string) => {
		const found = row.querySelector<HTMLElement>(`${cell} ${LINE_NUMBER}`);
		return found ? Number(found.dataset.lineNumber) : undefined;
	};
	const textIn = (row: Element, cell: string) =>
		row.querySelector(`${cell} pre`)?.textContent ?? "";
	const newLineIn = (row: Element) => numberIn(row, NEW_POSITION_CELL);
	let after = 0;
	return rows.map((row, index) => {
		if (row.matches(HUNK_HEADER)) {
			const next = rows.slice(index + 1).find((r) => newLineIn(r));
			after = next ? (newLineIn(next) ?? 1) - 1 : after;
			return { row, lines: [] };
		}
		const lines: DiffLine[] = [];
		const line = numberIn(row, REMOVED_CELL);
		if (line !== undefined)
			lines.push({
				kind: "removed",
				line,
				after,
				text: textIn(row, REMOVED_CELL),
			});
		const newLine = numberIn(row, ADDED_CELL);
		if (newLine !== undefined)
			lines.push({
				kind: "added",
				line: newLine,
				text: textIn(row, ADDED_CELL),
			});
		after = newLineIn(row) ?? after;
		return { row, lines };
	});
}

/** The added and removed lines on display in a diff; none while GitLab keeps it collapsed. */
export const linesIn = (root: ParentNode): readonly DiffLine[] =>
	readRows(root).flatMap(({ lines }) => lines);

/** The added and removed lines in GitLab's HTML for one file. */
export function parseLines(html: string): readonly DiffLine[] {
	return linesIn(parseHtml(html));
}

/**
 * Marks the lines that came from the target branch, and all of a section that has no others. The
 * style sheet hides what is marked, except for lines with a thread. Returns how many lines those are,
 * or undefined if none of the author's lines were found, in which case nothing is marked.
 */
export function markTargetLines(
	element: HTMLElement,
	findTargetLines: FindTargetLines,
): number | undefined {
	const rows = readRows(element);
	const all = rows.flatMap(({ lines }) => lines);
	const fromTarget = findTargetLines(all);
	if (fromTarget.size === all.length) return undefined;
	const sections: Row[][] = [[]];
	for (const row of rows) {
		if (row.row.matches(HUNK_HEADER)) sections.push([]);
		sections.at(-1)?.push(row);
	}
	const onlyTarget = (lines: readonly DiffLine[]) =>
		lines.length > 0 && lines.every((line) => fromTarget.has(line));
	let count = 0;
	for (const section of sections) {
		const whole = onlyTarget(section.flatMap(({ lines }) => lines));
		for (const { row, lines } of section) {
			// Side by side, a row can hold two lines and is shown if one of them is the author's.
			if (onlyTarget(lines)) count += lines.length;
			else if (!whole) continue;
			row.classList.add(CLASS.targetLine);
		}
	}
	return count;
}

/** Runs whenever files appear in the list, at any depth: streamed ones sit in a wrapper. */
export function observeAddedFiles(
	list: HTMLElement | null,
	onAdded: () => void,
): MutationObserver | undefined {
	if (!list) return undefined;
	const isFile = (node: Node) =>
		node instanceof HTMLElement &&
		(node.localName === DIFF_FILE || node.querySelector(DIFF_FILE) !== null);
	const observer = new MutationObserver((records) => {
		if (records.some((record) => [...record.addedNodes].some(isFile)))
			onAdded();
	});
	observer.observe(list, { subtree: true, childList: true });
	return observer;
}

/**
 * Whether the files on the page look the way this extension expects. One recognisable file is
 * enough: a single odd one is no sign that GitLab changed its page.
 */
export function hasKnownFiles(
	list: HTMLElement,
	hashes: ReadonlySet<string>,
): boolean {
	return [...list.querySelectorAll(DIFF_FILE)].some(
		(element) =>
			hashes.has(element.id) &&
			fileData(element) !== undefined &&
			element.querySelector(VIEWED_CHECKBOX) !== null,
	);
}

/** Runs for each click on a file's Viewed checkbox, before GitLab handles it. */
export function onViewedClick(
	onClick: (file: Element) => void,
	signal: AbortSignal,
): void {
	window.addEventListener(
		"click",
		({ target }) => {
			if (!(target instanceof Element) || !target.matches(ANY_VIEWED_CHECKBOX))
				return;
			const file = target.closest(DIFF_FILE);
			if (file) onClick(file);
		},
		{ capture: true, signal },
	);
}

export type ViewedChange = Readonly<{
	element: HTMLElement;
	path: FilePath;
	headSha: CommitSha;
	viewed: boolean;
}>;

/**
 * Reports each time the user ticks or unticks Viewed, by mouse or keyboard. GitLab also sets the
 * tick when it starts a file up, in the same step that enables the checkbox; that is not reported.
 */
export function observeViewed(
	root: HTMLElement,
	onChange: (change: ViewedChange) => void,
): MutationObserver {
	const observer = new MutationObserver((records) => {
		const starting = new Set<HTMLElement>();
		const toggled = new Map<HTMLElement, boolean>();
		for (const { attributeName, target } of records) {
			if (!(target instanceof HTMLElement)) continue;
			const element = target.closest(DIFF_FILE);
			if (!element) continue;
			if (attributeName === VIEWED_ATTRIBUTE) {
				toggled.set(element, target.hasAttribute(VIEWED_ATTRIBUTE));
			} else if (target.matches(VIEWED_CHECKBOX)) {
				starting.add(element);
			}
		}
		for (const [element, viewed] of toggled) {
			const data = starting.has(element) ? undefined : fileData(element);
			if (!data) continue;
			onChange({
				element,
				path: data.new_path,
				headSha: data.diff_refs.head_sha,
				viewed,
			});
		}
	});
	observer.observe(root, {
		subtree: true,
		attributes: true,
		attributeFilter: [VIEWED_ATTRIBUTE, "disabled"],
	});
	return observer;
}
