import { describe, expect, it } from 'vitest';
import type { Preferences } from '#lib/api/administration.js';
import type { ApiResult } from '#lib/api/settle.js';
import { parseChord } from '#lib/actions/chords.js';
import { PreferencesEditor, recordable } from './preferences.svelte.js';

const key = (name: string, extra = {}) => ({
	key: name,
	ctrl: false,
	shift: false,
	alt: false,
	command: false,
	...extra
});
const loaded = (userId = 'kim'): Preferences => ({
	schemaVersion: 1,
	userId,
	bindings: {
		skip_assignment: key('X'),
		undo_edit: key('Z', { ctrl: true }),
		future_action: key('Q')
	},
	panDragModifier: 'alt',
	continueWithOtherWorkflows: false
});

function held() {
	const sent: Preferences[] = [];
	let answer: (result: ApiResult<Preferences>) => void = () => {};
	const editor = new PreferencesEditor((body) => {
		sent.push(body);
		return new Promise((resolve) => (answer = resolve));
	});
	editor.receive(loaded());
	return { editor, sent, answer: (result: ApiResult<Preferences>) => answer(result) };
}

describe('preferences', () => {
	it('applies only saved keys, and keeps bindings this build does not know', async () => {
		const { editor, sent, answer } = held();
		expect(editor.overrides).toMatchObject({ skip_assignment: 'X', undo_edit: 'Primary+Z' });
		expect(editor.panModifier).toBe('Alt');
		editor.bind('skip_assignment', parseChord('K'));
		expect(editor.overrides.skip_assignment).toBe('X');
		const saving = editor.save();
		expect(await editor.save()).toBe(false);
		answer({ ok: true, value: sent[0]! });
		expect(await saving).toBe(true);
		expect(sent).toHaveLength(1);
		expect(sent[0]!.bindings.future_action).toEqual(key('Q'));
		expect(editor.overrides.skip_assignment).toBe('K');
		expect(editor.dirty).toBe(false);
	});

	it('keeps an edit made while saving, and one save at a time', async () => {
		const { editor, sent, answer } = held();
		editor.bind('skip_assignment', parseChord('K'));
		const saving = editor.save();
		editor.bind('skip_assignment', parseChord('J'));
		expect(await editor.save()).toBe(false);
		answer({ ok: true, value: sent[0]! });
		await saving;
		expect(editor.chord('skip_assignment')).toBe('J');
		expect(editor.dirty).toBe(true);
	});

	it('drops an answer that belongs to the previous account', async () => {
		const { editor, sent, answer } = held();
		editor.bind('skip_assignment', parseChord('K'));
		const saving = editor.save();
		editor.receive(null);
		editor.receive(loaded('lee'));
		answer({ ok: true, value: sent[0]! });
		expect(await saving).toBe(false);
		expect(editor.saved?.userId).toBe('lee');
		expect(editor.overrides.skip_assignment).toBe('X');
	});

	it('blocks conflicts until a swap is complete', () => {
		const { editor } = held();
		const [skip, fit] = [editor.chord('skip_assignment'), editor.chord('fit_image')];
		editor.bind('skip_assignment', parseChord(fit));
		expect(editor.conflicts).toHaveLength(1);
		editor.bind('fit_image', parseChord(skip));
		expect(editor.conflicts).toHaveLength(0);
	});

	it('records only keys the server stores', () => {
		expect(
			['K', '+', '?', 'F5', 'MouseRight', 'ArrowUp'].map((k) => recordable(parseChord(k)))
		).toEqual(Array(6).fill(true));
		expect(recordable({ ...parseChord('A'), key: 'Ä' })).toBe(false);
	});
});
