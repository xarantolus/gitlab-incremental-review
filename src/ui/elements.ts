import { CLASS, type OurClass } from "../page-marks.ts";

type Child = Node | string;

type GitlabClass = "gl-button btn btn-default btn-sm" | "gl-link";

export function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className: OurClass | GitlabClass | "",
	...children: Child[]
): HTMLElementTagNameMap[K] {
	const element = document.createElement(tag);
	element.className = className;
	element.append(...children);
	return element;
}

export function button(label: string, onClick: () => void): HTMLButtonElement {
	const element = el("button", "gl-button btn btn-default btn-sm", label);
	element.type = "button";
	element.addEventListener("click", onClick);
	return element;
}

/** A short mark, with the explanation on hover. */
export function label(text: string, explanation: string): HTMLElement {
	const element = el("span", CLASS.label, text);
	element.title = explanation;
	return element;
}

export function link(label: string, href: string): HTMLAnchorElement {
	const element = el("a", "gl-link", label);
	element.href = href;
	return element;
}

export const plural = (count: number, one: string, many = `${one}s`) =>
	`${count} ${count === 1 ? one : many}`;
