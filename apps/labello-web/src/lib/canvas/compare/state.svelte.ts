/**
 * The comparison toggle's state (decision 06 REV-11, A5). Overlay is the
 * default: proposed geometry in the class colour with the original dotted
 * behind changed objects. O (the catalogue's "Show original") switches to the
 * original and back to whichever view was showing.
 */
import { offerAction } from '#lib/actions/registry.svelte.js';
import type { ComparisonMode } from '#lib/strings/en.js';

export type { ComparisonMode };

export const comparisonModes: readonly ComparisonMode[] = ['proposed', 'original', 'overlay'];

export class ComparisonState {
	mode = $state<ComparisonMode>('overlay');
	#back: Exclude<ComparisonMode, 'original'> = 'overlay';

	constructor(mode: ComparisonMode = 'overlay') {
		this.set(mode);
	}

	set(mode: ComparisonMode): void {
		if (mode !== 'original') this.#back = mode;
		this.mode = mode;
	}

	toggleOriginal(): void {
		this.set(this.mode === 'original' ? this.#back : 'original');
	}
}

/** Offer O for a comparison. Call during component initialisation. */
export function offerComparisonActions(state: () => ComparisonState | undefined): void {
	offerAction('toggleOriginal', {
		run: () => state()?.toggleOriginal(),
		enabled: () => !!state()
	});
}
