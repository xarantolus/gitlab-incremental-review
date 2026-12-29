import { z } from "zod/mini";
import {
	type ChangedFile,
	CommitSha,
	type FileHash,
	FilePath,
} from "../domain/types.ts";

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
	doc.querySelector<HTMLElement>("[data-diffs-list]");

export const diffElement = (list: HTMLElement, hash: FileHash) =>
	list.querySelector<HTMLElement>(`diff-file[id="${hash}"]`);

export const isParallel = (element: HTMLElement) =>
	fileData(element)?.viewer.includes("parallel") ?? false;

/** Puts a note under the file's header, where it stays visible while the file is collapsed. */
export function addNote(element: HTMLElement, note: HTMLElement): void {
	element.querySelector('[data-testid="rd-diff-file-header"]')?.after(note);
}

/** Turns GitLab's HTML for one file into nodes, with `note` in the file's header. */
export function parseDiffFile(
	html: string,
	options: Readonly<{
		file: ChangedFile;
		reviewId: string;
		note?: HTMLElement;
	}>,
): Readonly<{ element: HTMLElement; nodes: DocumentFragment }> | undefined {
	const template = document.createElement("template");
	template.innerHTML = html;
	const nodes = document.importNode(template.content, true);
	const element = nodes.querySelector<HTMLElement>("diff-file");
	if (!element || element.id !== options.file.hash) return undefined;
	element.dataset.codeReviewId = options.reviewId;
	const data: unknown = JSON.parse(element.dataset.fileData ?? "{}");
	element.dataset.fileData = JSON.stringify({
		...z.record(z.string(), z.unknown()).parse(data),
		code_review_id: options.reviewId,
	});
	if (options.note) addNote(element, options.note);
	return { element, nodes };
}

/** Runs whenever files appear in the list, at any depth: streamed ones sit in a wrapper. */
export function observeAddedFiles(
	list: HTMLElement | null,
	onAdded: () => void,
): MutationObserver | undefined {
	if (!list) return undefined;
	const isFile = (node: Node) =>
		node instanceof HTMLElement &&
		(node.localName === "diff-file" ||
			node.querySelector("diff-file") !== null);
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
	return [...list.querySelectorAll<HTMLElement>("diff-file")].some(
		(element) =>
			hashes.has(element.id) &&
			fileData(element) !== undefined &&
			element.querySelector("[data-viewed-checkbox]") !== null,
	);
}

// Several marks, so that a click is still noticed when GitLab renames one of them.
const VIEWED_CHECKBOX =
	'[data-viewed-checkbox], [data-click="toggleViewed"], input[id^="code-review-"]';

/** Runs for each click on a file's Viewed checkbox, before GitLab handles it. */
export function onViewedClick(
	onClick: (file: Element) => void,
	signal: AbortSignal,
): void {
	window.addEventListener(
		"click",
		({ target }) => {
			if (!(target instanceof Element) || !target.matches(VIEWED_CHECKBOX))
				return;
			const file = target.closest("diff-file");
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
			const element = target.closest<HTMLElement>("diff-file");
			if (!element) continue;
			if (attributeName === "data-viewed") {
				toggled.set(element, target.hasAttribute("data-viewed"));
			} else if (target.matches("[data-viewed-checkbox]")) {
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
		attributeFilter: ["data-viewed", "disabled"],
	});
	return observer;
}
