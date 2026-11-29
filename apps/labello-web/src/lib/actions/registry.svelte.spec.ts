import { afterEach, describe, expect, it } from 'vitest';
import { ActionRegistry } from './registry.svelte.js';

/** A keyboard event dispatched on `target`, the way the window listener sees it. */
function press(
	registry: ActionRegistry,
	target: Element,
	key: string,
	init: KeyboardEventInit = {}
): KeyboardEvent {
	const event = new KeyboardEvent('keydown', {
		key,
		code: init.code ?? (key === ' ' ? 'Space' : `Key${key.toUpperCase()}`),
		bubbles: true,
		cancelable: true,
		...init
	});
	target.addEventListener('keydown', (e) => registry.handleKeydown(e as KeyboardEvent), {
		once: true
	});
	target.dispatchEvent(event);
	return event;
}

function release(
	registry: ActionRegistry,
	key: string,
	code = key === ' ' ? 'Space' : `Key${key.toUpperCase()}`
) {
	registry.handleKeyup(new KeyboardEvent('keyup', { key, code }));
}

function mount(html: string): HTMLElement {
	const host = document.createElement('div');
	host.innerHTML = html;
	document.body.append(host);
	return host;
}

afterEach(() => {
	document.body.replaceChildren();
});

describe('shortcut dispatch', () => {
	it('fires a completion action once per fresh press', () => {
		const registry = new ActionRegistry({ apple: false });
		let runs = 0;
		registry.register('confirmAndNext', { run: () => runs++ });
		const body = document.body;

		expect(press(registry, body, ' ').defaultPrevented).toBe(true);
		expect(runs).toBe(1);
		// Auto-repeat, and a held key reported without `repeat`, never submit the next item.
		press(registry, body, ' ', { repeat: true });
		press(registry, body, ' ');
		expect(runs).toBe(1);
		release(registry, ' ');
		press(registry, body, ' ');
		expect(runs).toBe(2);
	});

	it('never confirms with a press that started while the action was unavailable', () => {
		const registry = new ActionRegistry({ apple: false });
		let busy = true;
		let runs = 0;
		registry.register('confirmAndNext', { run: () => runs++, enabled: () => !busy });
		const body = document.body;

		press(registry, body, ' ');
		busy = false;
		// Still the same press: held across the busy period, it stays spent.
		press(registry, body, ' ');
		press(registry, body, ' ', { repeat: true });
		expect(runs).toBe(0);
		release(registry, ' ');
		press(registry, body, ' ');
		expect(runs).toBe(1);
	});

	it('forgets held keys when the window loses focus', () => {
		const registry = new ActionRegistry({ apple: false });
		let runs = 0;
		registry.register('confirmAndNext', { run: () => runs++ });
		press(registry, document.body, ' ');
		registry.releaseAll();
		press(registry, document.body, ' ');
		expect(runs).toBe(2);
	});

	it('lets ordinary actions repeat', () => {
		const registry = new ActionRegistry({ apple: false });
		let runs = 0;
		registry.register('nextObject', { run: () => runs++ });
		press(registry, document.body, 'ArrowDown', { code: 'ArrowDown' });
		press(registry, document.body, 'ArrowDown', { code: 'ArrowDown', repeat: true });
		expect(runs).toBe(2);
	});

	it('consumes the key of an unavailable action without running it', () => {
		const registry = new ActionRegistry({ apple: false });
		let runs = 0;
		registry.register('confirmAndNext', { run: () => runs++, enabled: () => false });
		expect(press(registry, document.body, ' ').defaultPrevented).toBe(true);
		expect(runs).toBe(0);
	});

	it('leaves keys to text fields, except actions allowed there', () => {
		const registry = new ActionRegistry({ apple: false });
		const ran: string[] = [];
		registry.register('skip', { run: () => ran.push('skip') });
		registry.register('searchActions', { run: () => ran.push('search') });
		const host = mount(
			'<input type="text"><textarea></textarea><div contenteditable="true"></div>'
		);
		for (const field of host.children) {
			expect(press(registry, field, 'x').defaultPrevented).toBe(false);
		}
		press(registry, host.querySelector('input')!, 'k', { ctrlKey: true });
		expect(ran).toEqual(['search']);
	});

	it('lets Space and Enter activate a focused control instead of a second command', () => {
		const registry = new ActionRegistry({ apple: false });
		let runs = 0;
		registry.register('confirmAndNext', { run: () => runs++ });
		const host = mount(
			'<button>Skip</button><a href="#x">Link</a><div role="gridcell" tabindex="0"></div>'
		);
		for (const control of host.children) press(registry, control, ' ');
		expect(runs).toBe(0);
	});

	it('admits native activation of a focused control once per fresh press', () => {
		const registry = new ActionRegistry({ apple: false });
		const host = mount('<button>Confirm & next</button>');
		const button = host.querySelector('button')!;
		let enabled = true;
		const enter = (init: KeyboardEventInit = {}) =>
			new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ...init });
		// The control asks first, then the window listener records the key.
		const keydown = (init: KeyboardEventInit = {}) => {
			const event = enter(init);
			const admitted = registry.admitNativeActivation(event, enabled);
			press(registry, button, 'Enter', { code: 'Enter', ...init });
			return admitted;
		};
		expect(keydown()).toBe(true);
		expect(keydown({ repeat: true })).toBe(false);
		// Held without a repeat flag (some platforms) is still not fresh.
		expect(keydown()).toBe(false);
		release(registry, 'Enter', 'Enter');
		expect(keydown()).toBe(true);
		registry.releaseAll();
		expect(keydown()).toBe(true);
		release(registry, 'Enter', 'Enter');

		// A press that starts while the control is busy is spent: once the control
		// is enabled again, neither the held key nor its release counts.
		enabled = false;
		expect(keydown()).toBe(false);
		enabled = true;
		expect(keydown()).toBe(false);
		expect(keydown({ repeat: true })).toBe(false);
		release(registry, 'Enter', 'Enter');
		expect(keydown()).toBe(true);
	});

	it('leaves arrow keys to the composite widget that has focus', () => {
		const registry = new ActionRegistry({ apple: false });
		let runs = 0;
		registry.register('previous', { run: () => runs++ });
		const host = mount('<div role="radiogroup"><button role="radio">A</button></div>');
		press(registry, host.querySelector('[role="radio"]')!, 'ArrowLeft', { code: 'ArrowLeft' });
		expect(runs).toBe(0);
		press(registry, document.body, 'ArrowLeft', { code: 'ArrowLeft' });
		expect(runs).toBe(1);
	});

	it('blocks the workspace from menus and dialogs, except actions a surface accepts', () => {
		const registry = new ActionRegistry({ apple: false });
		const ran: string[] = [];
		registry.register('skip', { run: () => ran.push('skip') });
		registry.register('toggleWorkflowPanel', { run: () => ran.push('workflow') });
		const host = mount(
			'<div role="menu"><div role="menuitem" tabindex="-1">Item</div></div>' +
				'<div role="dialog" aria-modal="true" data-shortcut-scope="toggleWorkflowPanel"><button>Close</button></div>'
		);
		press(registry, host.querySelector('[role="menuitem"]')!, 'x');
		const inDrawer = host.querySelector('[role="dialog"] button')!;
		press(registry, inDrawer, 'x');
		press(registry, inDrawer, 'w');
		// Focus lost to the body while a modal is open still blocks.
		press(registry, document.body, 'x');
		expect(ran).toEqual(['workflow']);
	});

	it('matches modifiers exactly and uses personal overrides', () => {
		const registry = new ActionRegistry({ apple: false, overrides: { undo_edit: 'Primary+U' } });
		const ran: string[] = [];
		registry.register('undo', { run: () => ran.push('undo') });
		registry.register('redo', { run: () => ran.push('redo') });
		press(registry, document.body, 'z', { ctrlKey: true });
		press(registry, document.body, 'u', { ctrlKey: true });
		press(registry, document.body, 'Z', { ctrlKey: true, shiftKey: true });
		expect(ran).toEqual(['undo', 'redo']);
	});

	it('answers with the latest registration and falls back when it is withdrawn', () => {
		const registry = new ActionRegistry({ apple: false });
		const ran: string[] = [];
		registry.register('skip', { run: () => ran.push('outer') });
		const withdraw = registry.register('skip', { run: () => ran.push('inner') });
		press(registry, document.body, 'x');
		withdraw();
		press(registry, document.body, 'x');
		expect(ran).toEqual(['inner', 'outer']);
		expect(registry.available().map((entry) => entry.action.id)).toEqual(['skip']);
	});

	it('describes availability for menus and command search', () => {
		const registry = new ActionRegistry({ apple: false });
		registry.register('redo', {
			run: () => {},
			enabled: () => false,
			disabledReason: () => 'Nothing to redo'
		});
		expect(registry.describe('redo')).toMatchObject({
			enabled: false,
			disabledReason: 'Nothing to redo'
		});
		expect(registry.describe('undo')).toBeUndefined();
		expect(registry.run('redo')).toBe(false);
	});
});
