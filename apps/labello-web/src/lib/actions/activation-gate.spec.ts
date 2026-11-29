import { describe, expect, it } from 'vitest';
import { ActivationGate, type ClickSource } from './activation-gate.js';

const confirm = 'confirmAndNext';
const pointer = (pointerId?: number): ClickSource => ({ kind: 'pointer', pointerId });
const other: ClickSource = { kind: 'other' };

/** A whole pointer press on `confirm`: down, up, click. Returns whether it activated. */
function tap(gate: ActivationGate, id: number, atDown: boolean, atRelease = atDown): boolean {
	gate.pointerDown(id, confirm, atDown);
	gate.pointerUp(id);
	return gate.click(confirm, pointer(id), atRelease);
}

describe('activation gate: one pointer press', () => {
	for (const atDown of [true, false])
		for (const atRelease of [true, false])
			it(`${atDown ? 'enabled' : 'disabled'} at press, ${atRelease ? 'enabled' : 'disabled'} at release`, () => {
				expect(tap(new ActivationGate(), 1, atDown, atRelease)).toBe(atDown && atRelease);
			});

	it('activates once per press', () => {
		const gate = new ActivationGate();
		expect(tap(gate, 1, true)).toBe(true);
		expect(gate.click(confirm, pointer(1), true)).toBe(false);
	});

	it('needs an observed press on the same action, released', () => {
		const gate = new ActivationGate();
		expect(gate.click(confirm, pointer(1), true)).toBe(false);
		gate.pointerDown(1, 'skip', true);
		gate.pointerUp(1);
		expect(gate.click(confirm, pointer(1), true)).toBe(false);
		gate.pointerDown(1, confirm, true);
		expect(gate.click(confirm, pointer(1), true)).toBe(false);
	});

	it('turns a double click on a decision into one decision', () => {
		const gate = new ActivationGate();
		expect(tap(gate, 1, true)).toBe(true);
		// The first click made the decision busy before the second press.
		expect(tap(gate, 1, false, true)).toBe(false);
	});

	it('attributes a click without a pointer ID to the last release', () => {
		const gate = new ActivationGate();
		gate.pointerDown(1, confirm, false);
		gate.pointerUp(1);
		expect(gate.click(confirm, pointer(undefined), true)).toBe(false);
		gate.pointerDown(1, confirm, true);
		gate.pointerUp(1);
		expect(gate.click(confirm, pointer(undefined), true)).toBe(true);
	});

	it('drops a cancelled press', () => {
		const gate = new ActivationGate();
		gate.pointerDown(1, confirm, true);
		gate.pointerCancel(1);
		gate.pointerUp(1);
		expect(gate.click(confirm, pointer(1), true)).toBe(false);
		expect(tap(gate, 1, true)).toBe(true);
	});

	it('drops a press interrupted by blur or a hidden page', () => {
		const gate = new ActivationGate();
		gate.pointerDown(1, confirm, true);
		gate.releaseAll();
		gate.pointerUp(1);
		expect(gate.click(confirm, pointer(1), true)).toBe(false);
		expect(tap(gate, 1, true)).toBe(true);
	});
});

describe('activation gate: one key press', () => {
	for (const atDown of [true, false])
		it(`admits the first keydown only when enabled (${atDown ? 'enabled' : 'disabled'})`, () => {
			const gate = new ActivationGate();
			gate.keyDown('Space', false);
			expect(gate.admitKey('Space', atDown)).toBe(atDown);
			// Auto-repeat and a held key without the repeat flag continue the press,
			// whether or not the action has become available since.
			for (const repeat of [true, false]) {
				gate.keyDown('Space', repeat);
				expect(gate.admitKey('Space', true)).toBe(false);
			}
			gate.keyUp('Space');
			gate.keyDown('Space', false);
			expect(gate.admitKey('Space', true)).toBe(true);
		});

	it('offers each keydown once', () => {
		const gate = new ActivationGate();
		gate.keyDown('Enter', false);
		expect(gate.admitKey('Enter', true)).toBe(true);
		expect(gate.admitKey('Enter', true)).toBe(false);
	});

	it('never admits a key first seen auto-repeating', () => {
		const gate = new ActivationGate();
		gate.keyDown('Space', true);
		expect(gate.admitKey('Space', true)).toBe(false);
		gate.keyUp('Space');
		gate.keyDown('Space', false);
		expect(gate.admitKey('Space', true)).toBe(true);
	});

	it('admits a keydown that was not observed separately as a fresh press', () => {
		const gate = new ActivationGate();
		expect(gate.admitKey('Enter', true)).toBe(true);
		gate.keyDown('Enter', true);
		expect(gate.admitKey('Enter', true)).toBe(false);
	});

	it('makes held keys fresh again after blur or a hidden page', () => {
		const gate = new ActivationGate();
		gate.keyDown('Space', false);
		expect(gate.admitKey('Space', true)).toBe(true);
		gate.releaseAll();
		gate.keyDown('Space', false);
		expect(gate.admitKey('Space', true)).toBe(true);
	});

	it('lets a key click activate only while enabled', () => {
		const gate = new ActivationGate();
		gate.keyDown('Space', false);
		expect(gate.admitKey('Space', true)).toBe(true);
		gate.keyUp('Space');
		// Space clicks on release: the action became busy meanwhile.
		expect(gate.click(confirm, other, false)).toBe(false);
		expect(gate.click(confirm, other, true)).toBe(true);
	});
});

describe('activation gate: interleaved presses', () => {
	it('keeps a mouse press from busy separate from an Enter press', () => {
		// The re-review sequence: mouse held from busy, Enter once enabled,
		// mouse released after that confirmation finished.
		const gate = new ActivationGate();
		gate.pointerDown(1, confirm, false);
		gate.keyDown('Enter', false);
		expect(gate.admitKey('Enter', true)).toBe(true);
		expect(gate.click(confirm, other, true)).toBe(true);
		gate.keyUp('Enter');
		gate.pointerUp(1);
		expect(gate.click(confirm, pointer(1), true)).toBe(false);
		expect(tap(gate, 1, true)).toBe(true);
	});

	it('lets each press that started enabled activate once', () => {
		const gate = new ActivationGate();
		gate.pointerDown(1, confirm, true);
		gate.keyDown('Enter', false);
		expect(gate.admitKey('Enter', true)).toBe(true);
		expect(gate.click(confirm, other, true)).toBe(true);
		gate.pointerUp(1);
		expect(gate.click(confirm, pointer(1), true)).toBe(true);
		expect(gate.click(confirm, pointer(1), true)).toBe(false);
	});

	it('keeps a key pressed while busy spent across a pointer decision', () => {
		const gate = new ActivationGate();
		gate.keyDown('Space', false);
		expect(gate.admitKey('Space', false)).toBe(false);
		expect(tap(gate, 1, true)).toBe(true);
		gate.keyDown('Space', true);
		expect(gate.admitKey('Space', true)).toBe(false);
		gate.keyUp('Space');
		gate.keyDown('Space', false);
		expect(gate.admitKey('Space', true)).toBe(true);
	});

	for (const order of [
		[1, 2],
		[2, 1]
	])
		it(`tracks two touches independently, released ${order.join(' then ')}`, () => {
			const gate = new ActivationGate();
			gate.pointerDown(1, confirm, false);
			gate.pointerDown(2, confirm, true);
			const results = order.map((id) => {
				gate.pointerUp(id);
				return [id, gate.click(confirm, pointer(id), true)];
			});
			expect(Object.fromEntries(results)).toEqual({ 1: false, 2: true });
		});

	it('cancels one touch without touching the other', () => {
		const gate = new ActivationGate();
		gate.pointerDown(1, confirm, true);
		gate.pointerDown(2, confirm, true);
		gate.pointerCancel(1);
		gate.pointerUp(2);
		expect(gate.click(confirm, pointer(2), true)).toBe(true);
		gate.pointerUp(1);
		expect(gate.click(confirm, pointer(1), true)).toBe(false);
	});

	it('tracks two keys independently', () => {
		const gate = new ActivationGate();
		gate.keyDown('Space', false);
		expect(gate.admitKey('Space', false)).toBe(false);
		gate.keyDown('Enter', false);
		expect(gate.admitKey('Enter', true)).toBe(true);
		gate.keyDown('Space', true);
		expect(gate.admitKey('Space', true)).toBe(false);
		gate.keyDown('Enter', true);
		expect(gate.admitKey('Enter', true)).toBe(false);
		gate.keyUp('Space');
		gate.keyDown('Space', false);
		expect(gate.admitKey('Space', true)).toBe(true);
		gate.keyUp('Enter');
		gate.keyDown('Enter', false);
		expect(gate.admitKey('Enter', true)).toBe(true);
	});

	it('does not let a key release or keyboard click affect a held pointer', () => {
		const gate = new ActivationGate();
		gate.pointerDown(1, confirm, false);
		gate.keyDown('Space', false);
		gate.admitKey('Space', true);
		gate.keyUp('Space');
		gate.click(confirm, other, true);
		gate.click(confirm, other, true);
		gate.pointerUp(1);
		expect(gate.click(confirm, pointer(1), true)).toBe(false);
	});

	it('forgets every press after blur or a hidden page mid-interleaving', () => {
		const gate = new ActivationGate();
		gate.pointerDown(1, confirm, true);
		gate.keyDown('Space', false);
		expect(gate.admitKey('Space', true)).toBe(true);
		gate.releaseAll();
		gate.pointerUp(1);
		expect(gate.click(confirm, pointer(1), true)).toBe(false);
		expect(gate.click(confirm, pointer(undefined), true)).toBe(false);
		gate.keyDown('Space', false);
		expect(gate.admitKey('Space', true)).toBe(true);
	});
});
