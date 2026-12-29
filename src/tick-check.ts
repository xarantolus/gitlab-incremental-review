const DEADLINE_MS = 3000;

/** Notices clicks on Viewed that never lead to saved progress. */
export function createTickCheck(onMissed: () => void, signal: AbortSignal) {
	const waiting = new Map<Element, ReturnType<typeof setTimeout>>();
	const settle = (file: Element) => {
		clearTimeout(waiting.get(file));
		waiting.delete(file);
	};
	signal.addEventListener("abort", () => {
		for (const file of [...waiting.keys()]) settle(file);
	});
	return {
		clicked(file: Element) {
			settle(file);
			waiting.set(
				file,
				setTimeout(() => {
					waiting.delete(file);
					onMissed();
				}, DEADLINE_MS),
			);
		},
		/** The click was dealt with: saved, or the user was told why not. */
		settle,
	};
}
