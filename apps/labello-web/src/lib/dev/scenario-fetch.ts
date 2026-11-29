import { getResponse } from 'msw';
import { scenarioHandlers, type ScenarioName } from './scenarios.js';

/**
 * Resolves requests against a named scenario without intercepting the
 * network, for component tests that need deterministic server answers.
 * Requests the scenario does not handle get a 404 so gaps fail loudly.
 */
export function scenarioFetch(name: ScenarioName): (request: Request) => Promise<Response> {
	const handlers = scenarioHandlers(name);
	return async (request) => {
		const response = await getResponse(handlers, request);
		if (!response) return new Response(null, { status: 404 });
		// `HttpResponse.error()` stands for a lost connection, which fetch reports by rejecting.
		if (response.type === 'error') throw new TypeError('Failed to fetch');
		return response;
	};
}
