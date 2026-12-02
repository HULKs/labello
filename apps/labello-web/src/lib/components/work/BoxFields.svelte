<script lang="ts">
	import type { BoxGeometry } from '#lib/api/contract.js';
	import { work as copy } from '#lib/strings/en.js';

	/**
	 * Keyboard geometry for the one box of an Objects item, in percent of the
	 * image. The canvas tool (package 30) replaces it as the primary editor;
	 * until then it is the input the draft coordinator protects. Arrow keys
	 * step 0.1, Shift 1.
	 */
	let {
		geometry,
		disabled = false,
		onchange
	}: {
		geometry: BoxGeometry;
		disabled?: boolean;
		onchange: (geometry: BoxGeometry) => void;
	} = $props();

	type Side = 'x' | 'y' | 'width' | 'height';
	const sides: { side: Side; label: string }[] = [
		{ side: 'x', label: copy.box.left },
		{ side: 'y', label: copy.box.top },
		{ side: 'width', label: copy.box.width },
		{ side: 'height', label: copy.box.height }
	];

	const id = $props.id();
	const percent = (value: number) => Math.round(value * 1000) / 10;
	const format = (value: number) => percent(value).toFixed(1);

	/** Text being typed per field; the geometry stays the source of truth otherwise. */
	let typing = $state<Partial<Record<Side, string>>>({});

	function clampTo(next: BoxGeometry): BoxGeometry {
		const width = Math.min(1, Math.max(0.001, next.width));
		const height = Math.min(1, Math.max(0.001, next.height));
		return {
			kind: 'box',
			x: Math.min(1 - width, Math.max(0, next.x)),
			y: Math.min(1 - height, Math.max(0, next.y)),
			width,
			height
		};
	}

	function set(side: Side, value: number) {
		const rounded = Math.round(value * 10) / 1000;
		onchange(clampTo({ ...geometry, [side]: rounded }));
	}

	function oninput(side: Side, event: Event) {
		const text = (event.currentTarget as HTMLInputElement).value;
		typing[side] = text;
		const parsed = Number(text.replace(',', '.'));
		if (text.trim() !== '' && Number.isFinite(parsed)) set(side, parsed);
	}

	function onkeydown(side: Side, event: KeyboardEvent) {
		if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
		event.preventDefault();
		const step = (event.shiftKey ? 1 : 0.1) * (event.key === 'ArrowUp' ? 1 : -1);
		typing[side] = undefined;
		set(side, percent(geometry[side]) + step);
	}
</script>

<fieldset class="flex min-w-0 flex-col gap-3" {disabled} aria-describedby="{id}-help">
	<legend class="mb-1 text-sm font-semibold text-lb-ink">{copy.box.legend}</legend>
	<p id="{id}-help" class="text-xs text-lb-muted">{copy.box.help}</p>
	<div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
		{#each sides as { side, label } (side)}
			<div class="flex min-w-0 flex-col gap-1.5">
				<label for="{id}-{side}" class="text-sm text-lb-muted">{label}</label>
				<div
					class="focus-within:outline-lb-focus flex h-11 min-w-0 items-center gap-1 rounded-control border border-input bg-lb-sunken px-2.5 focus-within:outline-2 focus-within:outline-offset-2 has-disabled:border-lb-rule has-disabled:bg-transparent"
				>
					<input
						id="{id}-{side}"
						type="text"
						inputmode="decimal"
						autocomplete="off"
						spellcheck="false"
						class="w-full min-w-0 flex-1 bg-transparent text-right font-mono text-base text-lb-ink tabular-nums outline-none disabled:text-lb-muted"
						value={typing[side] ?? format(geometry[side])}
						oninput={(event) => oninput(side, event)}
						onblur={() => (typing[side] = undefined)}
						onkeydown={(event) => onkeydown(side, event)}
					/>
					<span class="font-mono text-xs text-lb-muted" aria-hidden="true">{copy.box.unit}</span>
				</div>
			</div>
		{/each}
	</div>
</fieldset>
