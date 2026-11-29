/**
 * Key chords in the server's notation (`crates/labello-domain/src/keybindings.rs`):
 * `Primary` is Ctrl, or Command on Apple platforms, then `Shift`, then `Alt`,
 * then one key, joined with `+`. Single letters are upper case; named keys use
 * `KeyboardEvent.key` names such as `Space`, `ArrowLeft` and `Delete`.
 */
export interface Chord {
	key: string;
	primary: boolean;
	shift: boolean;
	alt: boolean;
}

const named: Record<string, string> = {
	' ': 'Space',
	Spacebar: 'Space',
	Esc: 'Escape',
	Del: 'Delete',
	Left: 'ArrowLeft',
	Right: 'ArrowRight',
	Up: 'ArrowUp',
	Down: 'ArrowDown'
};

/** Keys whose character already depends on Shift, so Shift is not part of the chord. */
const shiftedSymbols = new Set(['?', '+', '!', '@', '#', '$', '%', '^', '&', '*', '(', ')', '_']);

function normalizeKey(key: string): string {
	const mapped = named[key] ?? key;
	return mapped.length === 1 ? mapped.toUpperCase() : mapped;
}

export function parseChord(text: string): Chord {
	// `+` alone, or a trailing `++`, is the plus key itself.
	const parts =
		text === '+'
			? ['+']
			: text.endsWith('++')
				? [...text.slice(0, -2).split('+'), '+']
				: text.split('+');
	const key = parts.pop();
	if (!key) throw new Error(`Empty key chord ${JSON.stringify(text)}`);
	const chord: Chord = { key: normalizeKey(key), primary: false, shift: false, alt: false };
	for (const modifier of parts) {
		if (modifier === 'Primary') chord.primary = true;
		else if (modifier === 'Shift') chord.shift = true;
		else if (modifier === 'Alt') chord.alt = true;
		else throw new Error(`Unknown modifier ${JSON.stringify(modifier)} in ${JSON.stringify(text)}`);
	}
	return chord;
}

export function chordToString(chord: Chord): string {
	return [chord.primary && 'Primary', chord.shift && 'Shift', chord.alt && 'Alt', chord.key]
		.filter(Boolean)
		.join('+');
}

export function isApplePlatform(): boolean {
	if (typeof navigator === 'undefined') return false;
	const platform =
		(navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
		navigator.platform;
	return /mac|iphone|ipad|ipod/i.test(platform);
}

/** The chord a keyboard event produces, or undefined for a lone modifier. */
export function chordFromEvent(event: KeyboardEvent, apple = isApplePlatform()): Chord | undefined {
	if (['Control', 'Meta', 'Shift', 'Alt', 'AltGraph', 'OS'].includes(event.key)) return undefined;
	const key = normalizeKey(event.key);
	return {
		key,
		primary: apple ? event.metaKey : event.ctrlKey,
		shift: event.shiftKey && !shiftedSymbols.has(key),
		alt: event.altKey
	};
}

export function chordsEqual(a: Chord, b: Chord): boolean {
	return a.key === b.key && a.primary === b.primary && a.shift === b.shift && a.alt === b.alt;
}

const keyNames: Record<string, string> = {
	Space: 'Space',
	ArrowLeft: '←',
	ArrowRight: '→',
	ArrowUp: '↑',
	ArrowDown: '↓',
	Delete: 'Delete',
	Escape: 'Esc',
	Enter: 'Enter'
};

/** Visible label inside a `kbd` mark: `Ctrl+Z`, `⌘Z`, `Shift+↑`, `Space`. */
export function formatChord(chord: Chord, apple = isApplePlatform()): string {
	const key = keyNames[chord.key] ?? chord.key;
	if (apple) {
		return `${chord.alt ? '⌥' : ''}${chord.shift ? '⇧' : ''}${chord.primary ? '⌘' : ''}${key}`;
	}
	return [chord.primary && 'Ctrl', chord.shift && 'Shift', chord.alt && 'Alt', key]
		.filter(Boolean)
		.join('+');
}

const ariaKeys: Record<string, string> = { '+': 'Plus' };

/** The `aria-keyshortcuts` token: modifiers and keys as the ARIA specification names them. */
export function ariaChord(chord: Chord, apple = isApplePlatform()): string {
	const key = ariaKeys[chord.key] ?? chord.key;
	return [
		chord.primary && (apple ? 'Meta' : 'Control'),
		chord.shift && 'Shift',
		chord.alt && 'Alt',
		key
	]
		.filter(Boolean)
		.join('+');
}

/** Spoken form for descriptions: `Ctrl+Shift+Z`, `Command+Z`. */
export function spokenChord(chord: Chord, apple = isApplePlatform()): string {
	const key = chord.key === '+' ? 'Plus' : chord.key === '-' ? 'Minus' : chord.key;
	return [
		chord.primary && (apple ? 'Command' : 'Ctrl'),
		chord.shift && 'Shift',
		chord.alt && 'Alt',
		key
	]
		.filter(Boolean)
		.join('+');
}
