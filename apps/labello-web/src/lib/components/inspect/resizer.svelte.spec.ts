import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import NavigatorResizer from './NavigatorResizer.svelte';

it('resizes the image list from the keyboard and by dragging', async () => {
	const onresize = vi.fn();
	const oncommit = vi.fn();
	const onreset = vi.fn();
	const { container } = await render(NavigatorResizer, {
		railWidth: 44,
		value: 320,
		min: 240,
		max: 720,
		controls: 'list',
		onresize,
		oncommit,
		onreset
	});
	const handle = page.getByRole('separator', { name: 'Image list width' });
	await expect.element(handle).toHaveAttribute('aria-valuenow', '320');
	await expect.element(handle).toHaveAttribute('aria-orientation', 'vertical');
	await expect.element(handle).toHaveAttribute('aria-controls', 'list');
	await expect.element(handle).toHaveAccessibleDescription(/arrows resize/);
	// A 44 px touch target of its own (docs/ui-design-guidelines.md), not an overlay.
	const target = (handle.element() as HTMLElement).getBoundingClientRect();
	expect(target.width).toBeGreaterThanOrEqual(44);
	const grip = container.querySelector('[data-testid="inspect-resizer-grip"]')!;
	const gripBox = grip.getBoundingClientRect();
	expect(gripBox.width).toBeGreaterThanOrEqual(44);
	expect(gripBox.height).toBeGreaterThanOrEqual(44);
	expect(getComputedStyle(handle.element(), '::before').content).toBe('none');

	(handle.element() as HTMLElement).focus();
	await userEvent.keyboard('{ArrowRight}');
	await userEvent.keyboard('{Shift>}{ArrowLeft}{/Shift}');
	await userEvent.keyboard('{Home}');
	await userEvent.keyboard('{End}');
	expect(onresize.mock.calls.map((call: unknown[]) => call[0])).toEqual([336, 256, 240, 720]);
	expect(oncommit).toHaveBeenCalledTimes(4);
	await userEvent.keyboard('{Enter}');
	expect(onreset).toHaveBeenCalledOnce();

	// Other keys, such as J and K, stay with the workspace.
	const outside = vi.fn();
	container.addEventListener('keydown', outside);
	await userEvent.keyboard('j');
	expect(outside).toHaveBeenCalledOnce();

	onresize.mockClear();
	oncommit.mockClear();
	const element = handle.element() as HTMLElement;
	const box = element.getBoundingClientRect();
	const at = (type: string, x: number) =>
		element.dispatchEvent(
			new PointerEvent(type, {
				bubbles: true,
				button: 0,
				pointerId: 7,
				clientX: x,
				clientY: box.top + 5
			})
		);
	at('pointerdown', box.left);
	at('pointermove', box.left + 40);
	at('pointerup', box.left + 40);
	expect(onresize).toHaveBeenLastCalledWith(360);
	expect(oncommit).toHaveBeenCalledOnce();
});
