<script lang="ts">
	import { navigatorBigStep, navigatorStep } from '#lib/inspect/navigator-width.js';
	import { inspect as copy } from '#lib/strings/en.js';

	/**
	 * The handle between the image list and the image: drag it, or focus it
	 * and use the arrow keys. Enter or a double click returns to the default.
	 * Collapsing stays with the explicit Hide images button.
	 */
	let {
		value,
		min,
		max,
		controls,
		onresize,
		oncommit,
		onreset
	}: {
		value: number;
		min: number;
		max: number;
		controls: string;
		onresize: (width: number) => void;
		oncommit: () => void;
		onreset: () => void;
	} = $props();

	const hintId = $props.id();
	let drag: { pointer: number; x: number; width: number } | undefined;

	function down(event: PointerEvent) {
		if (event.button !== 0) return;
		event.preventDefault();
		const handle = event.currentTarget as HTMLElement;
		try {
			handle.setPointerCapture(event.pointerId);
		} catch {
			// The pointer is already gone; the drag ends with its pointerup.
		}
		handle.focus({ preventScroll: true });
		drag = { pointer: event.pointerId, x: event.clientX, width: value };
	}
	function move(event: PointerEvent) {
		if (drag?.pointer !== event.pointerId) return;
		onresize(drag.width + event.clientX - drag.x);
	}
	function up(event: PointerEvent) {
		if (drag?.pointer !== event.pointerId) return;
		drag = undefined;
		oncommit();
	}
	function key(event: KeyboardEvent) {
		const step = event.shiftKey ? navigatorBigStep : navigatorStep;
		let next: number | undefined;
		if (event.key === 'ArrowLeft') next = value - step;
		else if (event.key === 'ArrowRight') next = value + step;
		else if (event.key === 'Home') next = min;
		else if (event.key === 'End') next = max;
		else if (event.key === 'Enter') {
			event.preventDefault();
			onreset();
			return;
		} else return;
		event.preventDefault();
		event.stopPropagation();
		onresize(next);
		oncommit();
	}
</script>

<!-- A focusable separator is interactive: the WAI-ARIA window splitter pattern. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
	role="separator"
	tabindex="0"
	aria-orientation="vertical"
	aria-label={copy.resizeImages}
	aria-describedby="{hintId}-hint"
	aria-controls={controls}
	aria-valuenow={Math.round(value)}
	aria-valuemin={min}
	aria-valuemax={max}
	data-testid="inspect-resizer"
	class="group relative z-10 w-2 shrink-0 cursor-col-resize touch-none outline-none select-none before:absolute before:inset-y-0 before:right-[-1rem] before:left-0 before:content-['']"
	onpointerdown={down}
	onpointermove={move}
	onpointerup={up}
	onpointercancel={up}
	ondblclick={onreset}
	onkeydown={key}
>
	<span
		aria-hidden="true"
		class="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-lb-rule group-hover:w-0.5 group-hover:bg-lb-edge group-focus-visible:w-1 group-focus-visible:bg-lb-signal"
	></span>
	<span id="{hintId}-hint" class="sr-only">{copy.resizeImagesHint}</span>
</div>
