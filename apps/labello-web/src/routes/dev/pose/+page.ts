import { error } from '@sveltejs/kit';

// This harness is a development page. Production builds answer 404
// and drop the harness module (see +page.svelte and check:bundle).
export function load() {
	if (!import.meta.env.DEV) error(404, 'Not found');
}
