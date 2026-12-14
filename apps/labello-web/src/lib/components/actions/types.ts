import type { Snippet } from 'svelte';
import type { ActionId } from '#lib/actions/catalog.js';
import type { ButtonVariant } from '#lib/components/ui/button/variants.js';

export interface BarItem {
	id: ActionId;
	icon?: Snippet;
	variant?: ButtonVariant;
}
