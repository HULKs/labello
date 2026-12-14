import type { GlyphState } from '#lib/components/ui/state/index.js';

/** Workflow status as the server spells it, drawn with the shared state glyphs. */
export function statusGlyph(status: string): GlyphState {
	switch (status) {
		case 'completed':
			return 'complete';
		case 'submitted':
			return 'review';
		case 'in_progress':
			return 'progress';
		case 'needs_correction':
			return 'correction';
		case 'adjudication_required':
			return 'warning';
		default:
			return 'pending';
	}
}
