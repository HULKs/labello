import { afterEach, expect, it, vi } from 'vitest';
import { observeFocus } from './display-context.js';

afterEach(() => vi.useRealTimers());

it('shows focus at its inclusive start, expires at the exclusive server end and cancels a departed scope', () => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2030-07-12'));
	const window = { taskId: 'boxes', percent: 31, sampled: 1_000, start: 1_100, end: 1_400 };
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
