/** The product's viewport matrix (web README, decision 15 Viewports). */
export const viewports = [
	{ name: 'desktop', width: 1440, height: 1000, deviceScaleFactor: 1 },
	{ name: 'ipad', width: 820, height: 1180, deviceScaleFactor: 2 },
	{ name: 'phone', width: 390, height: 844, deviceScaleFactor: 3 },
	// 1288 × 820 at 200% browser zoom lays out like 644 × 410 CSS pixels at DPR 2.
	{ name: 'zoom200', width: 644, height: 410, deviceScaleFactor: 2 },
	{ name: 'phone320', width: 320, height: 568, deviceScaleFactor: 2 },
	{ name: 'short320', width: 320, height: 320, deviceScaleFactor: 2 }
] as const;

/** Horizontal overflow of the page itself, in CSS pixels. */
export const pageOverflow = () =>
	document.documentElement.scrollWidth - document.documentElement.clientWidth;

/**
 * Horizontal overflow of the screen below the app bar: how far any element
 * inside `main` reaches past the viewport. The app bar is the shell's.
 */
export const contentOverflow = (root: string | void) => {
	const width = document.documentElement.clientWidth;
	const main = document.querySelector(root || 'main') ?? document.body;
	let widest = 0;
	for (const element of main.querySelectorAll('*')) {
		const box = element.getBoundingClientRect();
		if (box.width === 0 || box.height === 0) continue;
		// Elements scrolled inside their own container are not page overflow.
		let clipped = false;
		for (
			let parent = element.parentElement;
			parent && parent !== main;
			parent = parent.parentElement
		) {
			const style = getComputedStyle(parent);
			if (style.overflowX !== 'visible' && style.overflowX !== 'clip') {
				clipped = parent.getBoundingClientRect().right <= width + 0.5;
				break;
			}
		}
		if (!clipped) widest = Math.max(widest, box.right - width);
	}
	return Math.round(widest);
};
