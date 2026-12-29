import { el } from "./elements.ts";

const TAB_ID = "gir-tab";

/** Adds the tab next to Changes, or updates it. False if GitLab's Changes tab can't be found. */
export function showTab(
	options: Readonly<{ href: string; active: boolean }>,
): boolean {
	const changes = document.querySelector<HTMLElement>(
		'.merge-request-tabs [data-testid="diffs-tab"], .merge-request-tabs .diffs-tab',
	);
	if (!changes) return false;
	let tab = document.getElementById(TAB_ID);
	if (!tab) {
		const anchor = el("a", "", "Incremental changes");
		tab = el("li", "", anchor);
		tab.id = TAB_ID;
		changes.after(tab);
	}
	const anchor = tab.querySelector("a");
	if (anchor && anchor.getAttribute("href") !== options.href)
		anchor.href = options.href;
	if (tab.classList.contains("active") !== options.active) {
		tab.classList.toggle("active", options.active);
	}
	if (!anchor) return false;
	if (options.active) {
		if (changes.classList.contains("active"))
			changes.classList.remove("active");
		const changesLink = changes.querySelector("a");
		if (changesLink?.hasAttribute("aria-current"))
			changesLink.removeAttribute("aria-current");
		if (!anchor.hasAttribute("aria-current"))
			anchor.setAttribute("aria-current", "page");
	} else if (anchor.hasAttribute("aria-current")) {
		anchor.removeAttribute("aria-current");
	}
	return true;
}

/** On the incremental page GitLab's Changes tab must load the page anew to get its own diffs. */
export function reloadForChangesTab(
	event: MouseEvent,
	changesUrl: string,
): void {
	if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey)
		return;
	if (!(event.target instanceof Element)) return;
	if (!event.target.closest(".merge-request-tabs .diffs-tab a")) return;
	event.preventDefault();
	event.stopImmediatePropagation();
	location.assign(changesUrl);
}
