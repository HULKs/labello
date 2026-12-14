import { tick } from 'svelte';
import { expect } from 'vitest';
import type { page } from 'vitest/browser';

/** Activate a control in the mounted document. Release journeys exercise browser input and focus. */
export async function activateControl(control: ReturnType<typeof page.getByRole>) {
	await expect.element(control).toBeVisible();
	await expect.element(control).not.toHaveAttribute('aria-disabled', 'true');
	const element = control.element();
	if (!(element instanceof HTMLElement)) throw new Error('Expected an HTML control');
	element.focus();
	element.click();
	await tick();
}
