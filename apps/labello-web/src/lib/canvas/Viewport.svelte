<script lang="ts" module>
	import type { ToolFrame } from './types.js';

	export interface ViewportStatus {
		phase: 'idle' | 'loading' | 'ready' | 'failed';
	}

	export type PanModifier = 'Control' | 'Alt' | 'Shift' | 'Meta';
	export type { ToolFrame };
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { canvas as copy } from '#lib/strings/en.js';
	import type { Picture } from './image-source.svelte.js';
	import { pointerKind } from './hit-tolerance.js';
	import { screenToImage } from './transform.js';
	import type { CanvasTool } from './types.js';
	import type { ViewportController } from './viewport.svelte.js';

	/**
	 * One HTML image and one overlay layer under a single original-pixel
	 * transform (decision 04). The viewport owns navigation, pointer capture
	 * and cancellation; the tool owns editing. Hit tolerance is in CSS pixels,
	 * so neither zoom nor device pixel ratio changes what a press reaches.
	 */
	let {
		controller,
		picture,
		phase = 'ready',
		tool,
		interactive = true,
		label = copy.label,
		panModifier = 'Control',
		overlay,
		status,
		class: className = ''
	}: {
		controller: ViewportController;
		picture: Picture | undefined;
		phase?: 'idle' | 'loading' | 'ready' | 'failed';
		tool?: CanvasTool;
		/** False while an item loads: input is blocked, the picture stays (CNV-02). */
		interactive?: boolean;
		label?: string;
		panModifier?: PanModifier;
		overlay?: Snippet<[ToolFrame]>;
		/** Shown over the frame when the image is missing or failed. */
		status?: Snippet<[ViewportStatus]>;
		class?: string;
	} = $props();

	const descriptionId = `viewport-description-${Math.random().toString(36).slice(2, 9)}`;
	let surface = $state<HTMLDivElement>();
	let hoverCursor = $state('default');

	type Navigation = { kind: 'pan'; pointerId: number; last: { x: number; y: number } } | undefined;
	let navigation = $state.raw<Navigation>();
	let mousePosition: { clientX: number; clientY: number } | undefined;
	/** The pointer whose press the tool owns. */
	let toolPointer: number | undefined;
	/** Fingers on the canvas, for two-finger pan and pinch (CNV-20). */
	// Never rendered: plain bookkeeping for the pinch, so not reactive.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const touches = new Map<number, { x: number; y: number }>();
	let pinch: { centroid: { x: number; y: number }; distance: number } | undefined;
	/** Once a pen hovers or touches, fingers navigate and never annotate (CNV-23). */
	let penSeen = false;
	let lastPressType = 'mouse';
	/** The pen pointer that owns the tool's gesture, which finger navigation never cancels (CNV-22). */
	let penPointer: number | undefined;

	const frame = $derived(controller.frame);
	const cursor = $derived(
		navigation
			? 'grabbing'
			: tool?.active
				? tool.gestureCursor
				: controller.panMode
					? 'grab'
					: interactive
						? hoverCursor
						: 'default'
	);

	// Every navigation request supersedes an ordinary gesture, even a no-op at a
	// zoom limit: Fit, wheel, zoom steps, panning and resizing discard its
	// preview (CNV-08, CNV-18).
	// A pen's gesture survives finger navigation (CNV-20, CNV-22).
	$effect(() =>
		controller.onViewChange(() => {
			if (toolPointer !== undefined && toolPointer === penPointer) return;
			if (tool?.active || toolPointer !== undefined) cancelTool();
		})
	);

	function notePointer(event: PointerEvent) {
		mousePosition =
			event.pointerType === 'mouse'
				? { clientX: event.clientX, clientY: event.clientY }
				: undefined;
		// The first pen hover or press turns finger drawing off until reload (CNV-23).
		if (event.pointerType !== 'pen' || penSeen) return;
		penSeen = true;
		if (toolPointer !== undefined && toolPointer !== penPointer) cancelTool();
	}

	$effect(() => {
		const element = surface;
		if (!element) return;
		const observer = new ResizeObserver(([entry]) => {
			if (!entry) return;
			const box = entry.contentRect;
			controller.resize({ width: box.width, height: box.height });
		});
		observer.observe(element);
		// Wheel zoom must cancel page scroll, which needs a non-passive listener.
		const onwheel = (event: WheelEvent) => {
			event.preventDefault();
			// Chromium truncates wheel coordinates to whole CSS pixels. At 48×
			// even half a pixel of lost pointer precision moves the target 24 px.
			if (
				mousePosition &&
				(Math.floor(mousePosition.clientX) !== event.clientX ||
					Math.floor(mousePosition.clientY) !== event.clientY)
			)
				mousePosition = undefined;
			const point = local(mousePosition ?? event);
			controller.wheel(point, event.deltaX, event.deltaY);
		};
		element.addEventListener('wheel', onwheel, { passive: false });
		return () => {
			observer.disconnect();
			element.removeEventListener('wheel', onwheel);
		};
	});

	function local(event: { clientX: number; clientY: number }) {
		const rect = surface!.getBoundingClientRect();
		return { x: event.clientX - rect.left, y: event.clientY - rect.top };
	}

	function toolInput(event: PointerEvent) {
		const current = controller.frame!;
		return {
			point: screenToImage(local(event), current.transform),
			pointer: pointerKind(event.pointerType)
		};
	}

	function modifierHeld(event: PointerEvent): boolean {
		return panModifier === 'Control'
			? event.ctrlKey
			: panModifier === 'Alt'
				? event.altKey
				: panModifier === 'Shift'
					? event.shiftKey
					: event.metaKey;
	}

	function cancelTool() {
		if (toolPointer !== undefined && surface?.hasPointerCapture(toolPointer))
			surface.releasePointerCapture(toolPointer);
		toolPointer = undefined;
		tool?.cancel();
	}

	function startPinch() {
		const points = [...touches.values()];
		if (points.length < 2) return;
		const [a, b] = points as [{ x: number; y: number }, { x: number; y: number }];
		pinch = {
			centroid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
			distance: Math.hypot(a.x - b.x, a.y - b.y)
		};
	}

	function onpointerdown(event: PointerEvent) {
		if (!surface || !controller.frame) return;
		lastPressType = event.pointerType;
		notePointer(event);
		surface.focus({ preventScroll: true });

		if (event.pointerType === 'touch') {
			touches.set(event.pointerId, local(event));
			surface.setPointerCapture(event.pointerId);
			if (touches.size >= 2) {
				// A second finger navigates; it cancels a finger's drawing, never a pen's.
				if (toolPointer !== undefined && toolPointer !== penPointer) cancelTool();
				startPinch();
				return;
			}
			if (penSeen || !interactive) return;
		}

		if (!interactive) return;
		const pans =
			event.button === 1 || (event.button === 0 && (modifierHeld(event) || controller.panMode));
		if (pans) {
			event.preventDefault();
			if (toolPointer !== undefined && toolPointer !== penPointer) cancelTool();
			navigation = { kind: 'pan', pointerId: event.pointerId, last: local(event) };
			surface.setPointerCapture(event.pointerId);
			return;
		}
		if (event.button !== 0 || !tool || toolPointer !== undefined) return;
		if (tool.pointerDown(toolInput(event), controller.frame)) {
			event.preventDefault();
			toolPointer = event.pointerId;
			if (event.pointerType === 'pen') penPointer = event.pointerId;
			surface.setPointerCapture(event.pointerId);
		}
	}

	function onpointermove(event: PointerEvent) {
		notePointer(event);
		if (!controller.frame) return;
		if (event.pointerType === 'touch' && touches.has(event.pointerId)) {
			touches.set(event.pointerId, local(event));
			if (pinch && touches.size >= 2) {
				const previous = pinch;
				startPinch();
				const next = pinch;
				controller.zoomAround(
					previous.centroid,
					previous.distance > 0 ? next.distance / previous.distance : 1,
					next.centroid
				);
				return;
			}
		}
		if (navigation && navigation.pointerId === event.pointerId) {
			const point = local(event);
			controller.pan(point.x - navigation.last.x, point.y - navigation.last.y);
			navigation = { ...navigation, last: point };
			return;
		}
		if (toolPointer === event.pointerId) {
			tool?.pointerMove(toolInput(event), controller.frame);
			return;
		}
		if (tool && interactive && toolPointer === undefined && !navigation)
			hoverCursor = tool.hover(toolInput(event), controller.frame);
	}

	function endPointer(event: PointerEvent, commit: boolean) {
		if (event.pointerType === 'touch') {
			touches.delete(event.pointerId);
			if (touches.size < 2) pinch = undefined;
			else startPinch();
		}
		if (navigation?.pointerId === event.pointerId) navigation = undefined;
		if (toolPointer === event.pointerId) {
			toolPointer = undefined;
			if (penPointer === event.pointerId) penPointer = undefined;
			if (commit && controller.frame) tool?.pointerUp(toolInput(event), controller.frame);
			else tool?.cancel();
		}
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			if (tool?.active) {
				event.preventDefault();
				cancelTool();
				return;
			}
			if (controller.panMode) {
				event.preventDefault();
				controller.panMode = false;
				return;
			}
		}
		if (!interactive || !tool || !controller.frame || event.isComposing) return;
		if (tool.keydown(event, controller.frame)) event.preventDefault();
	}

	function ondblclick() {
		// A pen's double tap never fits; a mouse or finger double-click does (CNV-18, CNV-22).
		if (lastPressType !== 'pen') controller.fit();
	}

	// Assigning the same blob URL to a different img can trigger another
	// asynchronous load. Move the decoded node into the viewport in one swap.
	function present(host: HTMLDivElement) {
		const next = picture;
		if (!next) return;
		// Comparison can show the same picture in a second viewport.
		const img = next.element && !next.element.isConnected ? next.element : new Image();
		if (img !== next.element) img.src = next.url;
		img.alt = '';
		img.draggable = false;
		img.dataset.quality = next.quality;
		img.className =
			'pointer-events-none absolute top-0 left-0 max-w-none origin-top-left [image-orientation:none]';
		$effect(() => {
			if (!frame) return;
			img.style.width = `${frame.image.width}px`;
			img.style.height = `${frame.image.height}px`;
			img.style.transform = transformCss ?? '';
		});
		host.replaceChildren(img);
	}

	const transformCss = $derived(
		frame
			? `translate(${frame.transform.offsetX}px, ${frame.transform.offsetY}px) scale(${frame.transform.scale})`
			: undefined
	);
</script>

<!-- An `application` surface: one focusable widget that owns its pointer and arrow keys,
     described by the object summary. Objects are reached through the mirrored list. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
	bind:this={surface}
	class="focus-visible:outline-lb-focus relative isolate min-h-0 touch-none overflow-hidden bg-lb-ground outline-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2 {className}"
	role="application"
	aria-roledescription={copy.roleDescription}
	aria-label={label}
	aria-describedby={descriptionId}
	aria-busy={phase === 'loading'}
	tabindex="0"
	style:cursor
	data-testid="viewport"
	data-zoom={controller.view.zoom}
	data-pan-mode={controller.panMode}
	{onpointerdown}
	{onpointermove}
	onpointerleave={() => (mousePosition = undefined)}
	onpointerover={notePointer}
	onpointerup={(event) => endPointer(event, true)}
	onpointercancel={(event) => endPointer(event, false)}
	onlostpointercapture={(event) => {
		if (toolPointer === event.pointerId) endPointer(event, false);
	}}
	oncontextmenu={(event) => event.preventDefault()}
	{ondblclick}
	{onkeydown}
>
	{#if picture && frame}
		<div aria-hidden="true" class="contents" {@attach present}></div>
	{/if}
	{#if frame && overlay}
		<div class="pointer-events-none absolute inset-0">
			{@render overlay(frame)}
		</div>
	{/if}
	{#if status && (phase !== 'ready' || !picture)}
		{@render status({ phase })}
	{/if}
	<p id={descriptionId} class="sr-only">{tool?.description ?? ''}</p>
</div>
