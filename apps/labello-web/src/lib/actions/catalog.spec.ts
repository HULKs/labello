import { describe, expect, it } from 'vitest';
import { completionCells, type CompletionImage } from '#lib/design/completion.js';
import { createRendererPalette, defaultClassColors, glyphFor } from '#lib/design/palette.js';
import { actionIds, catalog, shortcutConflicts, shortcutsFor } from './catalog.js';
import {
	ariaChord,
	chordFromEvent,
	chordToString,
	formatChord,
	isApplePlatform,
	parseChord,
	spokenChord,
	suppressesMetaKeyup
} from './chords.js';
import { placeActions } from './overflow.js';

describe('action catalogue', () => {
	it('names and describes every action once', () => {
		const labels = actionIds.map((id) => catalog[id].label);
		expect(new Set(labels).size).toBe(labels.length);
		for (const id of actionIds) {
			expect(catalog[id].label.trim()).not.toBe('');
			expect(catalog[id].description).toMatch(/\.$/);
		}
	});

	it('uses the glossary names for decisions', () => {
		expect(catalog.confirmAndNext.label).toBe('Confirm & next');
		expect(catalog.submitAndNext.label).toBe('Submit & next');
		expect(catalog.approve.label).toBe('Approve');
		expect(catalog.submitCorrection.label).toBe('Submit correction');
	});

	it('has no ambiguous default shortcuts in overlapping contexts', () => {
		expect(shortcutConflicts()).toEqual([]);
	});

	it('reports a personal override that collides with another action', () => {
		expect(shortcutConflicts({ skip_assignment: 'W' })).toEqual([
			{ chord: 'W', actions: ['skip', 'toggleWorkflowPanel'] }
		]);
	});

	it('lets one key mean different things in contexts that are never active together', () => {
		// R refocuses on an image and retries when there is no image; N marks a
		// point absent while annotating and rejects in review.
		expect(chordToString(shortcutsFor('refocus')[0]!)).toBe('R');
		expect(chordToString(shortcutsFor('retryImage')[0]!)).toBe('R');
		expect(chordToString(shortcutsFor('markNotPresent')[0]!)).toBe('N');
		expect(chordToString(shortcutsFor('rejectReviewObject')[0]!)).toBe('N');
	});

	it('makes every primary decision a pinned, fresh-press variant of next_image', () => {
		const decisions = actionIds.filter((id) => catalog[id].group === 'decision');
		expect(decisions).toHaveLength(11);
		for (const id of decisions) {
			expect(catalog[id]).toMatchObject({
				binding: 'next_image',
				completion: true,
				overflow: 'pinned'
			});
		}
		const workflow = actionIds.filter((id) => catalog[id].group === 'workflow');
		expect(actionIds.filter((id) => catalog[id].completion)).toEqual(
			actionIds.filter((id) => decisions.includes(id) || workflow.includes(id))
		);
	});

	it('makes every workflow command a completion action without a shortcut', () => {
		const workflow = actionIds.filter((id) => catalog[id].group === 'workflow');
		expect(workflow).toEqual([
			'confirmExclusion',
			'deleteCompanionBox',
			'revisitGuide',
			'reconcileCompanion',
			'refreshDiscovery',
			'startWork',
			'checkForWork',
			'reloadObject',
			'retryConfirmation',
			'takeOver',
			'retrySave'
		]);
		for (const id of workflow)
			expect(catalog[id]).toMatchObject({ completion: true, shortcuts: [] });
	});

	it('keeps side toggles, fit and refocus out of the More menu', () => {
		for (const id of ['toggleWorkflowPanel', 'toggleInspectorPanel', 'fit', 'refocus'] as const) {
			expect(catalog[id].overflow).toBe('pinned');
		}
	});

	it('applies a personal override by binding', () => {
		expect(shortcutsFor('confirmAndNext', { next_image: 'Enter' }).map(chordToString)).toEqual([
			'Enter'
		]);
		expect(shortcutsFor('approve', { next_image: 'Enter' }).map(chordToString)).toEqual(['Enter']);
	});
});

describe('key chords', () => {
	it('round-trips the server notation', () => {
		for (const text of ['Primary+Shift+Z', 'Shift+ArrowUp', 'Space', '+', 'Primary+,', '?']) {
			expect(chordToString(parseChord(text))).toBe(text);
		}
		expect(() => parseChord('Hyper+Z')).toThrow();
	});

	it('formats for the platform', () => {
		const redo = parseChord('Primary+Shift+Z');
		expect(formatChord(redo, false)).toBe('Ctrl+Shift+Z');
		expect(formatChord(redo, true)).toBe('⇧⌘Z');
		expect(ariaChord(redo, false)).toBe('Control+Shift+Z');
		expect(ariaChord(redo, true)).toBe('Meta+Shift+Z');
		expect(spokenChord(redo, true)).toBe('Command+Shift+Z');
		expect(formatChord(parseChord('ArrowLeft'), false)).toBe('←');
		expect(ariaChord(parseChord('+'), false)).toBe('Plus');
	});

	it('scopes the Meta keyup workaround to macOS and iPadOS', () => {
		// iPad Safari with a hardware keyboard drops the keyup of a key pressed
		// with Meta, as macOS does; iPad is a release gate, so it is intended.
		for (const platform of ['macOS', 'MacIntel', 'iPad'])
			expect(suppressesMetaKeyup(platform), platform).toBe(true);
		for (const platform of ['Windows', 'Win32', 'Linux x86_64', 'Android', 'Chrome OS', ''])
			expect(suppressesMetaKeyup(platform), platform).toBe(false);
		expect(isApplePlatform('iPad')).toBe(true);
	});

	it('reads events with the platform primary modifier', () => {
		const event = (init: Partial<KeyboardEvent>) =>
			({
				ctrlKey: false,
				metaKey: false,
				shiftKey: false,
				altKey: false,
				...init
			}) as KeyboardEvent;
		expect(chordFromEvent(event({ key: 'z', ctrlKey: true }), false)).toEqual(
			parseChord('Primary+Z')
		);
		expect(chordFromEvent(event({ key: 'z', ctrlKey: true }), true)).toEqual(parseChord('Z'));
		expect(chordFromEvent(event({ key: 'z', metaKey: true }), true)).toEqual(
			parseChord('Primary+Z')
		);
		expect(chordFromEvent(event({ key: ' ' }), false)).toEqual(parseChord('Space'));
		// The question mark needs Shift on most layouts; Shift is not part of its chord.
		expect(chordFromEvent(event({ key: '?', shiftKey: true }), false)).toEqual(parseChord('?'));
		expect(chordFromEvent(event({ key: 'Shift', shiftKey: true }), false)).toBeUndefined();
	});
});

describe('overflow placement', () => {
	const bar = [
		{ id: 'previous', width: 110, overflow: 1 },
		{ id: 'skip', width: 90, overflow: 2 },
		{ id: 'undo', width: 100, overflow: 5 },
		{ id: 'fit', width: 44, overflow: 'pinned' as const },
		{ id: 'tutorial', width: 130, overflow: 20 }
	];

	it('keeps everything inline when it fits, with no More', () => {
		expect(placeActions(bar, 600, 44)).toEqual({
			inline: ['previous', 'skip', 'undo', 'fit', 'tutorial'],
			overflow: []
		});
	});

	it('moves the lowest priorities into More first and keeps bar order', () => {
		expect(placeActions(bar, 420, 44)).toEqual({
			inline: ['previous', 'skip', 'undo', 'fit'],
			overflow: ['tutorial']
		});
	});

	it('never moves pinned actions and never skips past a priority that did not fit', () => {
		// After Previous, Skip (90) does not fit; Undo would, but stays behind Skip.
		expect(placeActions(bar, 260, 44)).toEqual({
			inline: ['previous', 'fit'],
			overflow: ['skip', 'undo', 'tutorial']
		});
		expect(placeActions(bar, 0, 44).inline).toEqual(['fit']);
	});
});

describe('completion cells', () => {
	const image = (
		index: number,
		left: CompletionImage['left'],
		reviewOnly = false
	): CompletionImage => ({
		id: `i${index}`,
		label: String(index).padStart(4, '0'),
		left,
		reviewOnly
	});

	it('gives each image its own cell up to 2,400 images', () => {
		const images = Array.from({ length: 2400 }, (_, index) => image(index, 0));
		expect(completionCells(images)).toHaveLength(2400);
	});

	it('buckets consecutive images above 2,400 and shows the worst state', () => {
		const images = Array.from({ length: 4801 }, (_, index) => image(index, index === 1 ? 3 : 0));
		const cells = completionCells(images);
		expect(cells).toHaveLength(1601);
		expect(cells[0]).toMatchObject({
			count: 3,
			left: 3,
			first: { label: '0000' },
			last: { label: '0002' }
		});
		expect(cells[1]).toMatchObject({ count: 3, left: 0, reviewOnly: false });
		expect(cells.at(-1)).toMatchObject({ count: 1 });
	});

	it('rings a cell only when all of its remaining work is review', () => {
		expect(completionCells([image(1, 1, true)])[0]?.reviewOnly).toBe(true);
		expect(completionCells([image(1, 0, true)])[0]?.reviewOnly).toBe(false);
		expect(completionCells([image(1, 1, true), image(2, 2)], 1)[0]?.reviewOnly).toBe(false);
	});

	it('treats unknown as worse than any count', () => {
		expect(completionCells([image(1, 3), image(2, 'unknown')], 1)[0]?.left).toBe('unknown');
		expect(completionCells([image(1, 'out'), image(2, 0)], 1)[0]?.left).toBe(0);
	});
});

describe('renderer palette', () => {
	it('assigns glyphs by class index modulo eight', () => {
		expect([0, 1, 7, 8, 9].map(glyphFor)).toEqual([
			'circle',
			'square',
			'hexagon',
			'circle',
			'square'
		]);
	});

	it('lower-cases configured colours and fills missing ones from the default palette', () => {
		const palette = createRendererPalette([
			{ id: 'ball', name: 'Ball', color: '#FF9A2E' },
			{ id: 'robot', name: 'Robot' },
			{ id: 'post', name: 'Goal post', color: 'teal' }
		]);
		expect(palette.classes.map((entry) => entry.color)).toEqual([
			'#ff9a2e',
			defaultClassColors[1],
			defaultClassColors[2]
		]);
		expect(palette.byId.get('robot')?.glyph).toBe('square');
		expect(palette.halo).toBe('#000000');
	});
});
