import { resolve } from '$app/paths';
import type { Destination } from './access.js';

/** The route of one dataset screen. */
export function destinationPath(datasetId: string, destination: Destination): string {
	switch (destination) {
		case 'annotate':
			return resolve('/datasets/[datasetId]/annotate', { datasetId });
		case 'review':
			return resolve('/datasets/[datasetId]/review', { datasetId });
		case 'inspect':
			return resolve('/datasets/[datasetId]/inspect', { datasetId });
		case 'admin':
			return resolve('/datasets/[datasetId]/admin', { datasetId });
	}
}
