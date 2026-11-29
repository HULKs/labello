import { error } from '@sveltejs/kit';

// The component gallery is a development page. Production builds answer 404
// and drop the gallery module (see +page.svelte and check:bundle).
export function load() {
	if (!import.meta.env.DEV) error(404, 'Not found');
}
