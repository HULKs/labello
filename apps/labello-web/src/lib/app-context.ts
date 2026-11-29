import { getContext, setContext } from 'svelte';
import type { LabelloApi } from '#lib/api/client.js';
import type { BoxObjectsWork } from '#lib/work/box-objects.svelte.js';

const apiKey = Symbol('labello-api');
const workKey = Symbol('labello-box-objects-work');

export function provideApi(api: LabelloApi): LabelloApi {
	return setContext(apiKey, api);
}

export function useApi(): LabelloApi {
	const api = getContext<LabelloApi | undefined>(apiKey);
	if (!api) throw new Error('The Labello API is not provided');
	return api;
}

/** One coordinator per browser tab, owned by the shell, so routes never claim on mount. */
export function provideWork(work: BoxObjectsWork): BoxObjectsWork {
	return setContext(workKey, work);
}

export function useWork(): BoxObjectsWork {
	const work = getContext<BoxObjectsWork | undefined>(workKey);
	if (!work) throw new Error('The work coordinator is not provided');
	return work;
}
