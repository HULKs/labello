import { describe, expect, it } from 'vitest';
import { ActivationGate, keyPress, pointerPress } from './activation-gate.js';

const confirm = 'confirmAndNext';

/**
 * A gate with one completion whose availability the test controls. Firing
 * makes it busy, like a submission in flight.
 */
function setup() {
	const gate = new ActivationGate();
	const state = { busy: false, fired: 0 };
	const enabled = () => (state.busy ? [] : [confirm]);
	const fire = (from: ReturnType<typeof keyPress> | undefined) => {
		const ran = gate.activate(confirm, from, !state.busy);
		if (ran) {
			state.fired += 1;
			state.busy = true;
		}
		return ran;
	};
	return {
		gate,
		state,
		/** The submission finished: the action is available again. */
		done: () => (state.busy = false),
		pointerDown: (id: number) => gate.pointerDown(id, enabled()),
		/** Release `id` and let its click try to activate. */
		pointerUp: (id: number) => {
			gate.pointerUp(id);
			return fire(pointerPress(id));
		},
		/** A keydown; Enter and Space on the decision try to activate on it. */
		keyDown: (code: string, repeat = false) => {
			gate.keyDown(code, repeat, enabled());
			return fire(keyPress(code));
		},
		keyUp: (code: string) => gate.keyUp(code),
		/** Command search, a menu without a press, a script or assistive technology. */
		other: () => fire(undefined)
	};
}

describe('activation gate: one pointer press', () => {
	for (const atDown of [true, false])
		for (const atRelease of [true, false])
			it(`${atDown ? 'enabled' : 'busy'} at press, ${atRelease ? 'enabled' : 'busy'} at release`, () => {
				const { state, pointerDown, pointerUp } = setup();
				state.busy = !atDown;
				pointerDown(1);
				state.busy = !atRelease;
				expect(pointerUp(1)).toBe(atDown && atRelease);
			});

	it('activates once per press, on its release', () => {
		const { gate, state, pointerDown, pointerUp } = setup();
		pointerDown(1);
		expect(gate.activate(confirm, pointerPress(1), true)).toBe(false);
		expect(pointerUp(1)).toBe(true);
		state.busy = false;
		expect(gate.activate(confirm, pointerPress(1), true)).toBe(false);
	});

	it('answers whether it would admit without recording anything', () => {
		const { gate, pointerDown } = setup();
		pointerDown(1);
		gate.pointerUp(1);
		expect(gate.admits(confirm, pointerPress(1), true)).toBe(true);
		expect(gate.admits(confirm, pointerPress(1), true)).toBe(true);
		expect(gate.activate(confirm, pointerPress(1), true)).toBe(true);
		expect(gate.admits(confirm, pointerPress(1), true)).toBe(false);
	});

	it('needs an observed press', () => {
		const { gate } = setup();
		expect(gate.activate(confirm, pointerPress(1), true)).toBe(false);
	});

	it('honours a control that was unavailable when the press began', () => {
		const { gate, pointerDown, pointerUp } = setup();
		pointerDown(1);
		gate.unavailableAtStart(pointerPress(1), confirm);
		expect(pointerUp(1)).toBe(false);
	});

	it('turns a double click on a decision into one decision', () => {
		const { pointerDown, pointerUp } = setup();
		pointerDown(1);
		expect(pointerUp(1)).toBe(true);
		pointerDown(1);
		expect(pointerUp(1)).toBe(false);
	});

	it('never activates a cancelled press', () => {
		const { gate, pointerDown, pointerUp } = setup();
		pointerDown(1);
		gate.pointerCancel(1);
		expect(pointerUp(1)).toBe(false);
		pointerDown(1);
		expect(pointerUp(1)).toBe(true);
	});

	it('forgets a press interrupted by blur or a hidden page', () => {
		const { gate, pointerDown, pointerUp } = setup();
		pointerDown(1);
		gate.releaseAll();
		expect(pointerUp(1)).toBe(false);
		pointerDown(1);
		expect(pointerUp(1)).toBe(true);
	});
});

describe('activation gate: one key press', () => {
	for (const busy of [false, true])
		it(`acts on the fresh keydown only (${busy ? 'busy' : 'enabled'} at keydown)`, () => {
			const { state, keyDown, keyUp, done } = setup();
			state.busy = busy;
			expect(keyDown('Space')).toBe(!busy);
			done();
			// Auto-repeat and a held key without the repeat flag continue the press.
			expect(keyDown('Space', true)).toBe(false);
			expect(keyDown('Space')).toBe(false);
			keyUp('Space');
			expect(keyDown('Space')).toBe(true);
		});

	it('never acts on a release', () => {
		const { gate, state, keyUp } = setup();
		state.busy = true;
		gate.keyDown('Enter', false, []);
		state.busy = false;
		keyUp('Enter');
		expect(gate.activate(confirm, keyPress('Enter'), true)).toBe(false);
	});

	it('never acts on a key first seen auto-repeating', () => {
		const { keyDown, keyUp } = setup();
		expect(keyDown('Space', true)).toBe(false);
		keyUp('Space');
		expect(keyDown('Space')).toBe(true);
	});

	it('makes held keys fresh again after blur or a hidden page', () => {
		const { gate, keyDown, done } = setup();
		expect(keyDown('Space')).toBe(true);
		done();
		gate.releaseAll();
		expect(keyDown('Space')).toBe(true);
	});

	it('ends only presses begun with Meta held when Meta is released (macOS)', () => {
		const { gate, state, keyDown, keyUp, done } = setup();
		// Space held without Meta: a Meta release leaves it down.
		expect(keyDown('Space')).toBe(true);
		done();
		gate.metaReleased();
		expect(keyDown('Enter')).toBe(false);
		keyUp('Enter');
		keyUp('Space');
		// Meta+K: macOS never sends K's keyup, so Meta's release ends it.
		gate.keyDown('MetaLeft', false, [confirm]);
		gate.keyDown('KeyK', false, [confirm], true);
		gate.keyUp('MetaLeft');
		expect(keyDown('Space')).toBe(true);
		expect(state.fired).toBe(2);
		keyUp('Space');
		done();
		gate.metaReleased();
		expect(keyDown('Space')).toBe(true);
	});
});

describe('activation gate: all clear', () => {
	it('admits nothing after a firing until every press is released', () => {
		const { state, keyDown, keyUp, pointerDown, pointerUp, other, done } = setup();
		expect(keyDown('Space')).toBe(true);
		done();
		pointerDown(1);
		expect(pointerUp(1)).toBe(false);
		expect(keyDown('Enter')).toBe(false);
		expect(other()).toBe(false);
		keyUp('Enter');
		expect(other()).toBe(false);
		keyUp('Space');
		expect(other()).toBe(true);
		expect(state.fired).toBe(2);
	});

	it('is clear at once after a click with nothing else down', () => {
		const { pointerDown, pointerUp, other, done } = setup();
		pointerDown(1);
		expect(pointerUp(1)).toBe(true);
		done();
		expect(other()).toBe(true);
	});

	it('Space held from enabled, Enter, release Space: one confirmation', () => {
		const { state, keyDown, keyUp, done } = setup();
		expect(keyDown('Space')).toBe(true);
		expect(keyDown('Enter')).toBe(false);
		done();
		keyUp('Space');
		keyUp('Enter');
		expect(state.fired).toBe(1);
		expect(keyDown('Space')).toBe(true);
	});

	it('mouse down, Space down, mouse up, Space up: one confirmation', () => {
		const { state, keyDown, keyUp, pointerDown, pointerUp, done } = setup();
		pointerDown(1);
		expect(keyDown('Space')).toBe(true);
		done();
		expect(pointerUp(1)).toBe(false);
		keyUp('Space');
		expect(state.fired).toBe(1);
		pointerDown(1);
		expect(pointerUp(1)).toBe(true);
	});

	it('mouse held from busy across an Enter decision: Enter confirms, the mouse does not', () => {
		const { state, keyDown, keyUp, pointerDown, pointerUp, done } = setup();
		pointerDown(1);
		expect(pointerUp(1)).toBe(true);
		pointerDown(1);
		done();
		expect(keyDown('Enter')).toBe(true);
		keyUp('Enter');
		done();
		expect(pointerUp(1)).toBe(false);
		expect(state.fired).toBe(2);
	});

	it('command search: a press on a busy result released after enable does not confirm', () => {
		const { pointerDown, pointerUp, other, done } = setup();
		expect(other()).toBe(true);
		pointerDown(1);
		done();
		expect(pointerUp(1)).toBe(false);
		pointerDown(1);
		expect(pointerUp(1)).toBe(true);
	});

	for (const order of [
		[1, 2],
		[2, 1]
	])
		it(`two touches from busy and enabled, released ${order.join(' then ')}: one confirmation`, () => {
			const { state, pointerDown, pointerUp, done } = setup();
			state.busy = true;
			pointerDown(1);
			done();
			pointerDown(2);
			const results = Object.fromEntries(order.map((id) => [id, pointerUp(id)]));
			expect(results).toEqual({ 1: false, 2: true });
		});

	it('two overlapping touches both from enabled: one confirmation', () => {
		const { state, pointerDown, pointerUp, done } = setup();
		pointerDown(1);
		pointerDown(2);
		expect(pointerUp(1)).toBe(true);
		done();
		expect(pointerUp(2)).toBe(false);
		expect(state.fired).toBe(1);
	});

	it('cancels one touch without touching the other', () => {
		const { gate, pointerDown, pointerUp } = setup();
		pointerDown(1);
		pointerDown(2);
		gate.pointerCancel(1);
		expect(pointerUp(2)).toBe(true);
	});

	it('two keys: Space from busy does not block an Enter from enabled', () => {
		const { state, keyDown, keyUp, done } = setup();
		state.busy = true;
		expect(keyDown('Space')).toBe(false);
		done();
		expect(keyDown('Enter')).toBe(true);
		done();
		expect(keyDown('Space', true)).toBe(false);
		keyUp('Space');
		expect(keyDown('Space')).toBe(false);
		keyUp('Space');
		keyUp('Enter');
		expect(keyDown('Space')).toBe(true);
	});

	it('forgets every press after blur or a hidden page mid-interleaving', () => {
		const { gate, keyDown, pointerDown, pointerUp, other, done } = setup();
		pointerDown(1);
		expect(keyDown('Space')).toBe(true);
		done();
		gate.releaseAll();
		expect(pointerUp(1)).toBe(false);
		expect(other()).toBe(true);
	});
});
