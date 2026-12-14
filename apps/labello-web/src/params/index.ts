import { defineParams } from '@sveltejs/kit/params';

// SvelteKit loads this file with plain Node at build time, so it imports
// nothing from the app. `navigation.spec.ts` keeps the list in step with
// `adminSections` in `#lib/navigation/access.ts`.
export const adminSectionParams = [
	'overview',
	'people',
	'schema',
	'automation',
	'images',
	'snapshots',
	'exports'
] as const;

export const params = defineParams({
	adminSection: (param) =>
		(adminSectionParams as readonly string[]).includes(param) ? param : undefined
});
