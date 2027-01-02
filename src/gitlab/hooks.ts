/** What we rely on in GitLab's page and its addresses. */

declare global {
	interface HTMLElementTagNameMap {
		"diff-file": HTMLElement;
	}
}

export const DIFF_FILE = "diff-file";
export const DIFFS_APP = "[data-rapid-diffs]";
export const DIFFS_LIST = "[data-diffs-list]";
export const OLD_DIFFS = "#diffs";
export const FILE_HEADER = '[data-testid="rd-diff-file-header"]';
export const HUNK_HEADER = "[data-hunk-header]";
export const REMOVED_CELL = '[data-change="removed"]';
export const ADDED_CELL = '[data-change="added"]';
export const NEW_POSITION_CELL = '[data-position="new"]';
export const LINE_NUMBER = "[data-line-number]";

export const SHOW_CHANGES_BUTTON = '[data-click="showChanges"]';
/** GitLab explains with this link why a generated file is collapsed. */
export const GENERATED_FILES_HELP = 'a[href*="#collapse-generated-files"]';
export const FILE_MENU_ITEMS = `${FILE_HEADER} script[type="application/json"]`;

export const VIEWED_ATTRIBUTE = "data-viewed";
export const VIEWED_CHECKBOX = "[data-viewed-checkbox]";
/** Several marks, so that a click is still noticed when GitLab renames one of them. */
export const ANY_VIEWED_CHECKBOX = `${VIEWED_CHECKBOX}, [data-click="toggleViewed"], input[id^="code-review-"]`;

export const MR_TABS = ".merge-request-tabs";
export const CHANGES_LINK = `${MR_TABS} a[data-action="diffs"], ${MR_TABS} .diffs-tab a`;
/** Where GitLab adds its tab bars. */
export const TAB_BAR_PARENTS = ".merge-request, #js-merge-sticky-header";

export const URL_PARAM = {
	version: "diff_id",
	since: "start_sha",
	commit: "commit_id",
} as const;
