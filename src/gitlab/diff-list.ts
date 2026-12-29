import { z } from "zod";
import {
	type ChangedFile,
	CommitSha,
	type FileHash,
	FilePath,
} from "../domain/types.ts";

const FileData = z.object({
	viewer: z.string().default(""),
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
	if (options.note) {
		element
			.querySelector('[data-testid="rd-diff-file-header"]')
			?.after(options.note);
	}
	return { element, nodes };
}

export type ViewedChange = Readonly<{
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
		const starting = new Set<Element | null>();
		const toggled = new Set<HTMLElement>();
		for (const { attributeName, target } of records) {
			if (!(target instanceof HTMLElement)) continue;
			if (
				attributeName === "disabled" &&
				target.matches("[data-viewed-checkbox]")
			) {
				starting.add(target.closest("diff-file"));
			} else if (
				attributeName === "data-viewed" &&
				target.localName === "diff-file"
			) {
				toggled.add(target);
			}
		}
		for (const element of toggled) {
			const data = starting.has(element) ? undefined : fileData(element);
			if (!data) continue;
			onChange({
				path: data.new_path,
				headSha: data.diff_refs.head_sha,
				viewed: element.hasAttribute("data-viewed"),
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
