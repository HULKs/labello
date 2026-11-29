<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';
	import { ui } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';

	/**
	 * Geometry in original-image pixels: mono, `px` suffix, numeric keyboard.
	 * Arrow keys step by 1, Shift by 10, within `min` and `max`.
	 */
	let {
		value = $bindable(0),
		min = 0,
		max = Number.MAX_SAFE_INTEGER,
		onValueChange,
		class: className,
		...rest
	}: Omit<HTMLInputAttributes, 'value' | 'min' | 'max' | 'type'> & {
		value?: number;
		min?: number;
		max?: number;
		onValueChange?: (value: number) => void;
	} = $props();

	let text = $derived(String(value));
	const clamp = (next: number) => Math.min(max, Math.max(min, Math.round(next)));

	function commit(next: number) {
		const clamped = clamp(next);
		value = clamped;
		text = String(clamped);
		onValueChange?.(clamped);
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
		event.preventDefault();
		const step = (event.shiftKey ? 10 : 1) * (event.key === 'ArrowUp' ? 1 : -1);
		commit(value + step);
	}

	function oninput(event: Event) {
		text = (event.currentTarget as HTMLInputElement).value;
		const parsed = Number(text);
		if (text.trim() !== '' && Number.isFinite(parsed)) {
			value = clamp(parsed);
			onValueChange?.(value);
		}
	}
</script>

<div
	class={cn(
		'focus-within:outline-lb-focus flex h-11 min-w-0 items-center gap-1 rounded-control border border-input bg-lb-sunken px-2.5 focus-within:outline-2 focus-within:outline-offset-2 has-aria-invalid:border-2 has-aria-invalid:border-lb-danger',
		className
	)}
>
	<input
		type="text"
		inputmode="numeric"
		autocomplete="off"
		spellcheck="false"
		class="w-full min-w-0 flex-1 bg-transparent text-right font-mono text-base text-lb-ink outline-none"
		value={text}
		{oninput}
		onblur={() => commit(value)}
		{onkeydown}
		{...rest}
	/>
	<span class="font-mono text-xs text-lb-muted" aria-hidden="true">{ui.pixels}</span>
</div>
