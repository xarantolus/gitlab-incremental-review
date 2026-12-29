import { el } from "./elements.ts";

const VISIBLE_MS = 10_000;

export function showToast(text: string): void {
	const toast = el("div", "gir-toast", text);
	toast.setAttribute("role", "alert");
	document.body.append(toast);
	setTimeout(() => toast.remove(), VISIBLE_MS);
}
