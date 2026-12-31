import { log } from "../log.ts";
import { CLASS } from "../page-marks.ts";
import { el } from "./elements.ts";

const VISIBLE_MS = 10_000;

export function showToast(text: string): void {
	log.warn(text);
	document.querySelector(`.${CLASS.toast}`)?.remove();
	const toast = el("div", CLASS.toast, text);
	toast.setAttribute("role", "alert");
	document.body.append(toast);
	setTimeout(() => toast.remove(), VISIBLE_MS);
}
