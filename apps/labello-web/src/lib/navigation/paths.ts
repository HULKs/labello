import { resolve } from '$app/paths';
import type { AdminSection, Destination } from './access.js';

// SvelteKit interpolates parameters verbatim and decodes them on route matching.
// Callers, including those reading page.params, always pass the original ID.
function datasetParams(datasetId: string) {
	return { datasetId: encodeURIComponent(datasetId) };
}

/** The explicit home route keeps the ID "new" distinct from registration. */
export function datasetHomePath(datasetId: string) {
	return resolve('/datasets/[datasetId]/home', datasetParams(datasetId));
}

/** The route of one dataset screen. */
export function destinationPath(datasetId: string, destination: Destination) {
	const params = datasetParams(datasetId);
	switch (destination) {
		case 'annotate':
			return resolve('/datasets/[datasetId]/annotate', params);
		case 'review':
			return resolve('/datasets/[datasetId]/review', params);
		case 'inspect':
			return resolve('/datasets/[datasetId]/inspect', params);
		case 'admin':
			return resolve('/datasets/[datasetId]/admin', params);
	}
}

export function adminSectionPath(datasetId: string, section: AdminSection) {
	return resolve('/datasets/[datasetId]/admin/[section=adminSection]', {
		...datasetParams(datasetId),
		section
	});
}
