/**
 * Size a workspace to the rest of the viewport below wherever it starts, so
 * the decision bar stays on screen and panels scroll inside it. The shell
 * grows with its content; a work route must not. Recomputed when the window
 * or anything above it (an update notice) changes size.
 */
export function fillViewport(node: HTMLElement) {
	const fit = () => {
		const top = node.getBoundingClientRect().top + window.scrollY;
		const height = (window.visualViewport?.height ?? window.innerHeight) - top;
		node.style.height = `${Math.max(240, Math.floor(height))}px`;
	};
	fit();
	// Fitting after a notice appears also shrinks the observed body. Let the
	// current resize delivery finish before changing its size again.
	let frame = 0;
	const observer = new ResizeObserver(() => {
		cancelAnimationFrame(frame);
		frame = requestAnimationFrame(fit);
	});
	observer.observe(document.body);
	window.addEventListener('resize', fit);
	window.visualViewport?.addEventListener('resize', fit);
	return {
		destroy() {
			observer.disconnect();
			cancelAnimationFrame(frame);
			window.removeEventListener('resize', fit);
			window.visualViewport?.removeEventListener('resize', fit);
		}
	};
}
