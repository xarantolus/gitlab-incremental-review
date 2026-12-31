import type { ChangedState } from "../domain/file-states.ts";
import type { Version } from "../domain/types.ts";
import { CLASS, SHOW_TARGET_ATTRIBUTE } from "../page-marks.ts";
import { button, el, label, link, plural } from "./elements.ts";
import { describeVersion } from "./version.ts";

/** `hiddenLines` is how many target branch lines are hidden, or undefined if they can't be told apart. */
export function changesNote(
	s: ChangedState,
	element: HTMLElement,
	hiddenLines: number | undefined,
): HTMLElement {
	const note = el(
		"div",
		CLASS.fileNote,
		label(
			`Since ${describeVersion(s.since)}`,
			"Only what changed since you last viewed this file",
		),
	);
	if (hiddenLines) {
		const name = (action: string) => {
			toggle.textContent = action;
			toggle.setAttribute("aria-label", `${action} target branch lines`);
		};
		const toggle = button("", () => {
			const shown = element.toggleAttribute(SHOW_TARGET_ATTRIBUTE);
			name(shown ? "Hide" : "Show");
		});
		name("Show");
		note.append(
			label(
				plural(hiddenLines, "target branch line"),
				"Changed by updating the target branch, not by the author",
			),
			toggle,
		);
	} else if (s.rebased && hiddenLines === undefined) {
		note.append(
			label(
				"May include target branch changes",
				"The target branch was updated since you last viewed this file",
			),
		);
	}
	return note;
}

export const fullDiffNote = (since: Version): HTMLElement =>
	el(
		"div",
		CLASS.fileNote,
		label(
			"Full diff",
			`Shorter than the changes since ${describeVersion(since)}`,
		),
	);

export function threadNote(count: number, overview: string): HTMLElement {
	const note = el(
		"div",
		CLASS.fileNote,
		label("Unchanged", "No changes since you last viewed this file"),
		// GitLab leaves threads on lines that are gone out of the diff, but never out of Overview.
		link(plural(count, "open thread"), overview),
	);
	note.classList.add(CLASS.threadNote);
	return note;
}
