import { el } from "./elements.ts";

type TabOptions = Readonly<{ href: string; active: boolean }>;

const CHANGES_LINK =
	'.merge-request-tabs a[data-action="diffs"], .merge-request-tabs .diffs-tab a';

/**
 * Keeps our tab next to each Changes tab. Some GitLab versions have a second tab bar that is added
 * later and takes over on scrolling down. The returned function updates them now; it says whether
 * there is a Changes tab at all.
 */
export function keepTabs(
	options: () => TabOptions,
	signal: AbortSignal,
): () => boolean {
	const update = () => {
		const links = document.querySelectorAll<HTMLAnchorElement>(CHANGES_LINK);
		for (const link of links) showTab(link, options());
		return links.length > 0;
	};
	const observer = new MutationObserver(() => {
		update();
		observe();
	});
	const observe = () => {
		const added = document.querySelectorAll(
			".merge-request, #js-merge-sticky-header",
		);
		for (const parent of added) observer.observe(parent, { childList: true });
		for (const tabs of document.querySelectorAll(".merge-request-tabs"))
			observer.observe(tabs, {
				subtree: true,
				childList: true,
				attributeFilter: ["class"],
			});
	};
	observe();
	signal.addEventListener("abort", () => observer.disconnect());
	return update;
}

function showTab(changesLink: HTMLAnchorElement, options: TabOptions): void {
	const changes = changesLink.closest("li");
	if (!changes) return;
	let tab = changes.parentElement?.querySelector<HTMLElement>(".gir-tab");
	if (!tab) {
		// GitLab's own classes, because its two tab bars space their links differently.
		tab = el(
			"li",
			"gir-tab",
			el("a", changesLink.className, "Incremental changes"),
		);
		changes.after(tab);
	}
	const anchor = tab.querySelector("a");
	if (!anchor) return;
	// Writing only what differs keeps the observer from running in circles.
	if (anchor.getAttribute("href") !== options.href) anchor.href = options.href;
	if (tab.classList.contains("active") !== options.active)
		tab.classList.toggle("active", options.active);
	if (options.active) {
		if (changes.classList.contains("active"))
			changes.classList.remove("active");
		if (changesLink.hasAttribute("aria-current"))
			changesLink.removeAttribute("aria-current");
		if (!anchor.hasAttribute("aria-current"))
			anchor.setAttribute("aria-current", "page");
	} else if (anchor.hasAttribute("aria-current")) {
		anchor.removeAttribute("aria-current");
	}
}

/** On the incremental page GitLab's Changes tab must load the page anew to get its own diffs. */
export function reloadForChangesTab(
	event: MouseEvent,
	changesUrl: string,
): void {
	if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey)
		return;
	if (!(event.target instanceof Element)) return;
	if (!event.target.closest(CHANGES_LINK)) return;
	event.preventDefault();
	event.stopImmediatePropagation();
	location.assign(changesUrl);
}
