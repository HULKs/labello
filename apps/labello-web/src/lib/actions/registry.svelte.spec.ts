import { afterEach, describe, expect, it } from 'vitest';
import { suppressesMetaKeyup } from './chords.js';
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

	it('can reopen Settings while the dismissed dialog animates out', () => {
		const registry = new ActionRegistry({ apple: false });
		let opened = false;
		registry.register('openSettings', {
			run: () => {
				opened = true;
			}
		});
		mount('<div role="dialog" aria-modal="true" data-state="closed"></div>');
		press(registry, document.body, ',', { code: 'Comma', ctrlKey: true });
		expect(opened).toBe(true);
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

	it('gives a shared chord to the enabled action, so a disabled sibling never swallows it', () => {
		const registry = new ActionRegistry({ apple: false });
		const runs: string[] = [];
		let correcting = false;
		registry.register('confirmAndNext', { run: () => runs.push('confirm'), enabled: () => false });
		registry.register('approve', { run: () => runs.push('approve'), enabled: () => !correcting });
		registry.register('submitCorrection', {
			run: () => runs.push('correct'),
			enabled: () => correcting
		});
		press(registry, document.body, ' ');
		release(registry, ' ');
		correcting = true;
		press(registry, document.body, ' ');
		release(registry, ' ');
		expect(runs).toEqual(['approve', 'correct']);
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
			'<button>Skip</button><a href="#x">Link</a><div role="gridcell" tabindex="0"></div>' +
				'<input type="radio"><input type="checkbox"><input type="file">'
		);
		for (const control of host.children) {
			expect(press(registry, control, ' ').defaultPrevented).toBe(false);
			release(registry, ' ');
		}
		expect(runs).toBe(0);
	});

	it('acts on a focused completion button once per fresh keydown, never on release', () => {
		const registry = new ActionRegistry({ apple: false });
		let runs = 0;
		let enabled = true;
		registry.register('confirmAndNext', { run: () => runs++ });
		const button = mount('<button>Confirm & next</button>').querySelector('button')!;
		// The button handles Enter and Space itself; the window then sees the same event.
		const keydown = (key: string, init: KeyboardEventInit = {}) => {
			let prevented = false;
			button.addEventListener(
				'keydown',
				(event) => {
					registry.activateFromKey(event, 'confirmAndNext', enabled);
					prevented = event.defaultPrevented;
				},
				{ once: true }
			);
			press(registry, button, key, { code: key === ' ' ? 'Space' : key, ...init });
			return prevented;
		};
		// The browser's own key click is always cancelled.
		expect(keydown('Enter')).toBe(true);
		expect(runs).toBe(1);
		keydown('Enter', { repeat: true });
		keydown('Enter');
		expect(runs).toBe(1);
		release(registry, 'Enter', 'Enter');
		keydown(' ');
		expect(runs).toBe(2);
		release(registry, ' ');

		// A press that starts while the control is busy never acts.
		enabled = false;
		keydown('Enter');
		enabled = true;
		keydown('Enter', { repeat: true });
		release(registry, 'Enter', 'Enter');
		expect(runs).toBe(2);
		keydown('Enter');
		expect(runs).toBe(3);
	});

	describe('activation from presses', () => {
		const pointer = (type: string, pointerId: number, init: PointerEventInit = {}) =>
			new PointerEvent(type, { pointerId, pointerType: 'mouse', ...init });
		const key = (type: string, code: string, init: KeyboardEventInit = {}) =>
			new KeyboardEvent(type, { key: code === 'Space' ? ' ' : code, code, ...init });

		function setup(apple = false, platform?: string) {
			const registry = new ActionRegistry(
				platform ? { apple, metaKeyupSuppressed: suppressesMetaKeyup(platform) } : { apple }
			);
			const state = { runs: 0, busy: false };
			registry.register('confirmAndNext', {
				run: () => {
					state.runs += 1;
					state.busy = true;
				},
				enabled: () => !state.busy
			});
			const down = (id: number, init: PointerEventInit = {}) =>
				registry.pointerDownOn(pointer('pointerdown', id, init), 'confirmAndNext', !state.busy);
			const click = (id: number, init: PointerEventInit = {}) => {
				registry.handlePointerup(pointer('pointerup', id, init));
				registry.handleClick(pointer('click', id, { detail: 1, ...init }));
				registry.activate('confirmAndNext', { enabled: !state.busy });
			};
			const keyDown = (code: string, init: KeyboardEventInit = {}) =>
				registry.activateFromKey(key('keydown', code, init), 'confirmAndNext', !state.busy);
			const keyUp = (code: string) => registry.handleKeyup(key('keyup', code));
			return { registry, state, down, click, keyDown, keyUp };
		}

		it('mouse held from busy across an Enter decision: Enter confirms, the mouse does not', () => {
			const { state, down, click, keyDown, keyUp } = setup();
			down(1);
			click(1);
			expect(state.runs).toBe(1);
			down(1);
			state.busy = false;
			keyDown('Enter');
			expect(state.runs).toBe(2);
			keyUp('Enter');
			state.busy = false;
			click(1);
			expect(state.runs).toBe(2);
			down(1);
			click(1);
			expect(state.runs).toBe(3);
		});

		it('Space held from enabled, Enter, release Space: one confirmation', () => {
			const { state, keyDown, keyUp } = setup();
			keyDown('Space');
			expect(state.runs).toBe(1);
			keyDown('Enter');
			state.busy = false;
			keyDown('Space', { repeat: true });
			keyUp('Space');
			keyUp('Enter');
			expect(state.runs).toBe(1);
			keyDown('Space');
			expect(state.runs).toBe(2);
		});

		it('mouse down, Space down, mouse up, Space up: one confirmation', () => {
			const { state, down, click, keyDown, keyUp } = setup();
			down(1);
			keyDown('Space');
			expect(state.runs).toBe(1);
			state.busy = false;
			click(1);
			keyUp('Space');
			expect(state.runs).toBe(1);
			down(1);
			click(1);
			expect(state.runs).toBe(2);
		});

		it('a touch tap and a pen press each confirm once', () => {
			const { state, down, click } = setup();
			down(7, { pointerType: 'touch' });
			click(7, { pointerType: 'touch' });
			state.busy = false;
			down(2, { pointerType: 'pen' });
			click(2, { pointerType: 'pen' });
			expect(state.runs).toBe(2);
		});

		it('attributes a synthesised click to the press being handled', () => {
			const { registry, state, down } = setup();
			// A menu item clicks itself on pointerup: the press began while busy.
			state.busy = true;
			down(1);
			state.busy = false;
			registry.handlePointerup(pointer('pointerup', 1));
			registry.handleClick(new PointerEvent('click', { pointerId: -1, pointerType: '' }));
			expect(registry.activate('confirmAndNext')).toBe(false);
			// Command search captures the press, then activates after its dialog closes.
			down(1);
			registry.handlePointerup(pointer('pointerup', 1));
			const from = registry.currentPress();
			expect(registry.activate('confirmAndNext', { from })).toBe(true);
		});

		it('admits a click without a press only when available and clear', async () => {
			const { registry, state, keyDown, keyUp } = setup();
			await new Promise((resolve) => setTimeout(resolve));
			expect(registry.activate('confirmAndNext', { from: null })).toBe(true);
			state.busy = false;
			keyDown('Space');
			expect(state.runs).toBe(2);
			state.busy = false;
			// Space is still down: not clear.
			expect(registry.activate('confirmAndNext', { from: null })).toBe(false);
			keyUp('Space');
			expect(registry.activate('confirmAndNext', { from: null })).toBe(true);
			expect(registry.activate('confirmAndNext', { from: null })).toBe(false);
		});

		const meta = (type: string) =>
			key(type, 'MetaLeft', { key: 'Meta', metaKey: type === 'keydown' });

		for (const apple of [false, true])
			it(`keeps a held Space down across a Meta tap (${apple ? 'macOS' : 'other platforms'})`, () => {
				const { registry, state, keyDown } = setup(apple);
				keyDown('Space');
				expect(state.runs).toBe(1);
				state.busy = false;
				registry.observeKeydown(meta('keydown'));
				registry.handleKeyup(meta('keyup'));
				keyDown('Enter');
				expect(state.runs).toBe(1);
			});

		for (const platform of [undefined, 'iPad'])
			it(`on ${platform ?? 'macOS'}, ends a key pressed with Meta when Meta is released`, () => {
				const { registry, state } = setup(true, platform);
				registry.observeKeydown(meta('keydown'));
				registry.observeKeydown(key('keydown', 'KeyK', { key: 'k', metaKey: true }));
				registry.handleKeyup(meta('keyup'));
				expect(registry.activate('confirmAndNext', { from: null })).toBe(true);
				state.busy = false;
				// No keyup for K arrives; Meta's release ended it, so the gate is clear.
				expect(registry.activate('confirmAndNext', { from: null })).toBe(true);
			});

		it('elsewhere, waits for the keyup of a key pressed with Meta', () => {
			const { registry, state, keyDown } = setup(false);
			keyDown('Space');
			state.busy = false;
			registry.handleKeyup(key('keyup', 'Space'));
			registry.observeKeydown(meta('keydown'));
			registry.observeKeydown(key('keydown', 'KeyK', { key: 'k', metaKey: true }));
			registry.handleKeyup(meta('keyup'));
			expect(registry.activate('confirmAndNext', { from: null })).toBe(true);
			state.busy = false;
			// K is still down here: not clear until its keyup.
			expect(registry.activate('confirmAndNext', { from: null })).toBe(false);
			registry.handleKeyup(key('keyup', 'KeyK', { key: 'k' }));
			expect(registry.activate('confirmAndNext', { from: null })).toBe(true);
		});
	});

	it('only deletes a selected object once and respects native fields and drawers', () => {
		const registry = new ActionRegistry({ apple: false, overrides: { delete_annotation: 'K' } });
		let runs = 0;
		registry.register('deleteObject', { run: () => runs++ });
		const host = mount(
			'<div role="listbox"><div role="option" aria-selected="true" data-object-id="a"></div>' +
				'<div role="option" aria-selected="false" data-object-id="b"></div></div>' +
				'<select></select><textarea></textarea>'
		);
		const selected = host.querySelector('[aria-selected="true"]')!;
		press(registry, selected, 'k');
		expect(runs).toBe(1);
		press(registry, selected, 'k', { repeat: true });
		press(registry, host.querySelector('[aria-selected="false"]')!, 'k');
		press(registry, host.querySelector('select')!, 'k');
		press(registry, host.querySelector('textarea')!, 'k');
		host.setAttribute('data-shortcut-scope', 'toggleInspectorPanel');
		press(registry, selected, 'k');
		expect(runs).toBe(1);
	});

	it('leaves arrow keys to the composite widget that has focus', () => {
		const registry = new ActionRegistry({ apple: false });
		let runs = 0;
		registry.register('previous', { run: () => runs++ });
		const host = mount(
			'<div role="radiogroup"><button role="radio">A</button></div>' +
				'<input type="radio"><input type="range">'
		);
		for (const control of host.querySelectorAll('[role="radio"], input')) {
			expect(press(registry, control, 'ArrowLeft', { code: 'ArrowLeft' }).defaultPrevented).toBe(
				false
			);
			release(registry, 'ArrowLeft', 'ArrowLeft');
		}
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
		expect(registry.activate('redo')).toBe(false);
	});
});
