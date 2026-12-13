import { describe, expect, it } from 'vitest';
import { EventSequence } from './sequence.js';

describe('event stream continuity', () => {
	it('accepts consecutive frames and ignores repeats', () => {
		const sequence = new EventSequence();
		expect(sequence.accept('a:1')).toBe('start');
		expect(sequence.accept('a:2')).toBe('next');
		expect(sequence.accept('a:2')).toBe('repeat');
		expect(sequence.accept('a:1')).toBe('repeat');
		expect(sequence.accept('a:3')).toBe('next');
	});

	it('reports a gap when frames were lost', () => {
		const sequence = new EventSequence();
		sequence.accept('a:1');
		expect(sequence.accept('a:4')).toBe('gap');
		expect(sequence.accept('a:5')).toBe('next');
	});

	it('reports a restart when the server incarnation changes', () => {
		const sequence = new EventSequence();
		sequence.accept('a:1');
		expect(sequence.accept('b:2')).toBe('restart');
	});

	it('treats unreadable ids as lost frames', () => {
		const sequence = new EventSequence();
		expect(sequence.accept(undefined)).toBe('gap');
		expect(sequence.accept('a:1')).toBe('gap');
		expect(sequence.accept('nonsense')).toBe('gap');
		for (const suffix of ['x', '', ' ', ' 2', '1e0', '+1', '0x1', '9007199254740992']) {
			expect(sequence.accept(`a:${suffix}`)).toBe('gap');
		}
		expect(sequence.accept('a:2')).toBe('next');
	});

	it('starts over for each connection', () => {
		const sequence = new EventSequence();
		sequence.accept('a:1');
		sequence.accept('a:2');
		sequence.reset();
		expect(sequence.accept('a:1')).toBe('start');
		expect(sequence.accept('a:2')).toBe('next');
	});

	it('keeps colons in the incarnation', () => {
		const sequence = new EventSequence();
		expect(sequence.accept('x:y:1')).toBe('start');
		expect(sequence.accept('x:y:2')).toBe('next');
	});
});
