import { getContext, setContext } from 'svelte';
import { same } from '#lib/admin/configuration.js';
import { actionIds, catalog, shortcutConflicts } from '#lib/actions/catalog.js';
import type { ActionId, BindingId, BindingOverrides } from '#lib/actions/catalog.js';
import { chordToString, parseChord, type Chord } from '#lib/actions/chords.js';
import type { Preferences, SavedChord } from '#lib/api/administration.js';
import type { ApiResult } from '#lib/api/settle.js';

const fromSaved = (saved: SavedChord): string =>
	chordToString({
		...parseChord(saved.key),
		primary: saved.ctrl || saved.command,
		shift: saved.shift,
		alt: saved.alt
	});

const toSaved = (chord: Chord): SavedChord => ({
	key: chord.key,
	ctrl: false,
	command: chord.primary,
	shift: chord.shift,
	alt: chord.alt
});

/** The keys the server stores (`supported_key_name`), without the ones a page needs itself. */
export const recordable = (chord: Chord): boolean =>
	/^([A-Z0-9:,\\/|?![\]{}`\-.+=;']|F\d{1,2}|Arrow(Up|Down|Left|Right)|Mouse(Right|Extra[12])|Backspace|Enter|Space|Insert|Delete|Home|End|Page(Up|Down))$/.test(
		chord.key
	);

/** One rebindable key and the actions that share it, in catalogue order. */
export const bindings: readonly { id: BindingId; actions: ActionId[] }[] = (() => {
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- fixed at load
	const ids = new Set(actionIds.flatMap((id) => catalog[id].binding ?? []));
	return [...ids].map((id) => ({
		id,
		actions: actionIds.filter((action) => catalog[action].binding === id)
	}));
})();

export const defaultChord = (id: BindingId): string =>
	catalog[bindings.find((entry) => entry.id === id)!.actions[0]!].shortcuts[0]!;

export function overridesOf(preferences: Preferences | null): BindingOverrides {
	return Object.fromEntries(
		bindings.flatMap(({ id }) => {
			const saved = preferences?.bindings[id];
			return saved ? [[id, fromSaved(saved)]] : [];
		})
	);
}

const panModifiers = {
	control: 'Control',
	alt: 'Alt',
	shift: 'Shift',
	command: 'Meta'
} as const;

/**
 * One account's shortcuts and preferences. Changes are staged, so two keys can
 * be swapped, and survive closing Settings until they are saved or discarded.
 */
export class PreferencesEditor {
	saved = $state.raw<Preferences | null>(null);
	staged = $state<Preferences | null>(null);
	saving = $state(false);
	/** The last save isn't confirmed: what `saved` holds may be out of date. */
	failed = $state(false);

	/** Not known to be saved. After a failed save that takes an answer, not only equal values. */
	readonly dirty = $derived(
		!!this.saved && (this.failed || !same(this.saved, $state.snapshot(this.staged)))
	);
	/** What the workspace follows: only what is saved. */
	readonly overrides = $derived(overridesOf(this.saved));
	readonly panModifier = $derived(panModifiers[this.saved?.panDragModifier ?? 'control']);
	readonly conflicts = $derived(
		shortcutConflicts(overridesOf(this.staged)).map((conflict) => conflict.actions)
	);

	constructor(
		private readonly save_: (body: Preferences) => Promise<ApiResult<Preferences>>,
		private readonly read: () => Promise<ApiResult<Preferences>>,
		private readonly stored: (value: Preferences) => void = () => undefined
	) {}

	/** A fresh read, or `null` when the account changed. */
	receive(current: Preferences | null): void {
		if (current && current.userId === this.saved?.userId && (this.dirty || this.saving)) return;
		this.saved = current;
		this.staged = current && structuredClone(current);
		this.failed = false;
		if (!current) this.saving = false;
	}

	chord(id: BindingId): string {
		const saved = this.staged?.bindings[id];
		return saved ? fromSaved(saved) : defaultChord(id);
	}

	bind(id: BindingId, chord: Chord): void {
		if (this.staged) this.staged.bindings[id] = toSaved(chord);
	}

	resetAll(): void {
		for (const { id } of bindings) this.bind(id, parseChord(defaultChord(id)));
		if (this.staged) this.staged.panDragModifier = 'control';
	}

	/** Back to what is saved, which is read again if a save was never confirmed. */
	async discard(): Promise<void> {
		this.staged = structuredClone(this.saved);
		const userId = this.saved?.userId;
		if (!this.failed || this.saving) return;
		this.saving = true;
		const answer = await this.read();
		if (this.saved?.userId !== userId) return;
		this.saving = false;
		if (answer.ok) this.#confirmed(answer.value, $state.snapshot(this.staged));
	}

	/** The server holds `value`. Edits made since `from` stay staged. */
	#confirmed(value: Preferences, from: Preferences | null): void {
		const untouched = same(from, $state.snapshot(this.staged));
		this.failed = false;
		this.saved = value;
		if (untouched) this.staged = structuredClone(value);
		this.stored(value);
	}

	async save(): Promise<boolean> {
		if (!this.staged || this.saving || !this.dirty || this.conflicts.length) return false;
		const submitted = $state.snapshot(this.staged);
		this.saving = true;
		const answer = await this.save_(submitted);
		// Signed out or switched accounts meanwhile: this answer is not theirs.
		if (this.saved?.userId !== submitted.userId) return false;
		this.saving = false;
		if (!answer.ok) {
			this.failed = true;
			return false;
		}
		this.#confirmed(answer.value, submitted);
		return true;
	}
}

const preferencesKey = Symbol('labello-preferences');
export const providePreferences = (editor: PreferencesEditor) => setContext(preferencesKey, editor);
export const usePreferences = () => getContext<PreferencesEditor>(preferencesKey);
