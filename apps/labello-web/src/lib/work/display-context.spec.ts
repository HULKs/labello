import { afterEach, expect, it, vi } from 'vitest';
import { createLabelloApi } from '#lib/api/client.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { observeFocus, workflowFocus } from './display-context.js';

afterEach(() => vi.useRealTimers());

it('respects the recorded pass and never widens an invalid focus to both passes', async () => {
	const api = createLabelloApi({
		baseUrl: 'https://example.test/api',
		fetch: scenarioFetch('dataAdmin')
	});
	const result = await api.stats.summary('robots');
	if (!result.ok) throw new Error('Missing scenario statistics');
	const summary = result.value;
	const focus = summary.data.datasets[0]?.stats.scoringFocus;
	if (!focus) throw new Error('Missing focus');
	const read = () => workflowFocus(summary, 'robots');
	expect(read()).toMatchObject({ taskId: 'robot-pose', pass: 'overview' });
	focus.pass = 'objects';
	expect(read()?.pass).toBe('objects');
	delete focus.pass;
	expect(read()).toBeUndefined();
	focus.ruleVersion = 2;
	expect(read()).toMatchObject({ taskId: 'robot-pose', pass: undefined });
	focus.ruleVersion = 4;
	expect(read()).toBeUndefined();
});

it('shows focus at its inclusive start, expires at the exclusive server end and cancels a departed scope', () => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2030-07-12'));
	const window = {
		taskId: 'boxes',
		pass: 'overview' as const,
		percent: 31,
		sampled: 1_000,
		start: 1_100,
		end: 1_400
	};
	const show = vi.fn(),
		refresh = vi.fn();
	const stop = observeFocus(window, Date.now(), show, refresh);
	expect(show).toHaveBeenLastCalledWith(undefined);
	vi.advanceTimersByTime(100);
	expect(show).toHaveBeenLastCalledWith(window);
	vi.advanceTimersByTime(299);
	expect(show).toHaveBeenLastCalledWith(window);
	vi.advanceTimersByTime(1);
	expect(show).toHaveBeenLastCalledWith(undefined);
	expect(refresh).toHaveBeenCalledOnce();
	stop();
	const stopNext = observeFocus(window, Date.now(), show, refresh);
	stopNext();
	vi.advanceTimersByTime(400);
	expect(show).toHaveBeenCalledTimes(4);
	expect(refresh).toHaveBeenCalledOnce();
});
