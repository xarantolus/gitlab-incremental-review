/** Everything of ours in the page that `style.css` refers to by name. */

export const CLASS = {
	bar: "gir-bar",
	barStatus: "gir-bar-status",
	barNotices: "gir-bar-notices",
	notice: "gir-notice",
	fileNote: "gir-file-note",
	threadNote: "gir-thread-note",
	fileFailed: "gir-file-failed",
	label: "gir-label",
	tab: "gir-tab",
	targetLine: "gir-target-line",
	toast: "gir-toast",
} as const;
export type OurClass = (typeof CLASS)[keyof typeof CLASS];

/** On a file while its target branch lines are shown. */
export const SHOW_TARGET_ATTRIBUTE = "data-gir-show-target";

export type PageState = "loading" | "ready" | "failed";

/** While loading or failed, GitLab's own list is covered. Undefined leaves its page as it is. */
export function setPageState(state: PageState | undefined): void {
	const { dataset } = document.documentElement;
	if (state) dataset.gir = state;
	else delete dataset.gir;
}
