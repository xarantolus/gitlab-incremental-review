import type { FilePath } from "../domain/types.ts";
import { log } from "../log.ts";
import { CLASS } from "../page-marks.ts";
import { button, el, link, plural } from "./elements.ts";

export type BarContent =
	| Readonly<{ kind: "loading" }>
	| Readonly<{
			kind: "failed";
			message: string;
			changesUrl: string;
			onRetry: () => void;
	  }>
	| Readonly<{ kind: "unsupported"; changesUrl: string }>
	| Readonly<{ kind: "unknown-page"; changesUrl: string }>
	| Readonly<{
			kind: "ready";
			newCount: number;
			changedCount: number;
			/** Unchanged files that are shown because of open threads. */
			threadCount: number;
			hiddenCount: number;
			/** How many of the hidden files did change, but only through the target branch. */
			hiddenByTargetCount: number;
			showHidden: boolean;
			sameAsTarget: readonly FilePath[];
			onToggleHidden: () => void;
	  }>;

export function summarize(newCount: number, changedCount: number): string {
	const changed = "changed since your last look";
	const unseen = "not viewed yet";
	if (newCount && changedCount)
		return `${plural(newCount + changedCount, "file")} to review: ${changedCount} ${changed}, ${newCount} ${unseen}.`;
	if (changedCount) return `${plural(changedCount, "file")} ${changed}.`;
	if (newCount) return `${plural(newCount, "file")} ${unseen}.`;
	return "Nothing changed since your last review.";
}

function describe(content: BarContent): (Node | string)[] {
	switch (content.kind) {
		case "loading":
			return ["Looking up what changed since your last review…"];
		case "failed":
			return [
				el("strong", "", "Incremental changes could not be loaded. "),
				content.message,
				button("Retry", content.onRetry),
				link("Open Changes", content.changesUrl),
			];
		case "unsupported":
			return [
				"This GitLab doesn't have the Changes page that incremental changes build on.",
				link("Open Changes", content.changesUrl),
			];
		case "unknown-page":
			return [
				el(
					"strong",
					"",
					"This GitLab's Changes page is different from what this extension knows. ",
				),
				"Files may be shown in full, and ticking Viewed may not be saved.",
				link("Open Changes", content.changesUrl),
			];
		case "ready": {
			const {
				newCount,
				changedCount,
				threadCount,
				hiddenCount,
				hiddenByTargetCount,
				sameAsTarget,
			} = content;
			const byTarget = hiddenByTargetCount
				? ` (${hiddenByTargetCount} changed only in the target branch)`
				: "";
			return [
				el("strong", "", summarize(newCount, changedCount)),
				...(threadCount
					? [
							`${plural(threadCount, "unchanged file has", "unchanged files have")} open threads.`,
						]
					: []),
				...(hiddenCount
					? [
							content.showHidden
								? `${plural(hiddenCount, "unchanged file")} shown in full.`
								: `${plural(hiddenCount, "unchanged file")} hidden${byTarget}.`,
							button(
								content.showHidden ? "Hide" : "Show",
								content.onToggleHidden,
							),
						]
					: []),
				...(sameAsTarget.length
					? [
							`Viewed files that no longer differ from the target branch: ${sameAsTarget.join(", ")}.`,
						]
					: []),
			];
		}
	}
}

export function createBar() {
	const status = el("div", CLASS.barStatus);
	status.setAttribute("role", "status");
	const notices = el("div", CLASS.barNotices);
	const element = el("section", CLASS.bar, status, notices);
	element.setAttribute("aria-label", "Incremental changes");
	const shown = new Set<string>();
	return {
		element,
		show(content: BarContent) {
			if (content.kind === "failed") log.warn(content.message);
			else if (content.kind !== "loading" && content.kind !== "ready")
				log.warn(`GitLab's Changes page can't be used: ${content.kind}.`);
			status.replaceChildren(
				...describe(content).map((part) =>
					typeof part === "string" ? el("span", "", part) : part,
				),
			);
		},
		/** Adds a notice that stays until the page is left. The same text is shown once. */
		notice(text: string, ...actions: HTMLElement[]) {
			if (shown.has(text)) return;
			shown.add(text);
			log.warn(text);
			const notice = el("p", CLASS.notice, text, ...actions);
			notice.setAttribute("role", "alert");
			notices.append(notice);
		},
	};
}
