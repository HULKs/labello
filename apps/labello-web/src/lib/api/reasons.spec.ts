import { expect, it } from 'vitest';
import { decodeReasons, reviewFeedback } from './reasons.js';

const entry = (overrides: object) => ({
	eventId: 'e',
	timestamp: '2026-01-01T10:00:00Z',
	action: 'review_comment',
	actorUserId: 'user_a',
	author: { githubLogin: 'rae', githubUserId: '1' },
	taskId: 'boxes',
	annotationId: null,
	text: 'Too wide',
	currentRound: true,
	superseded: false,
	...overrides
});

it('keeps current review feedback for the workflow and object, newest first', () => {
	const reasons = decodeReasons([
		entry({ eventId: '1' }),
		entry({ eventId: '2', annotationId: 'b' }),
		entry({ eventId: '3', annotationId: 'a', author: null }),
		entry({ eventId: '4', superseded: true }),
		entry({ eventId: '5', currentRound: false }),
		entry({ eventId: '6', taskId: 'pose' }),
		entry({ eventId: '7', action: 'annotation_edit' }),
		entry({ eventId: '8', action: 'work_returned_to_review' })
	]);
	const shown = reviewFeedback(reasons, 'boxes', 'a');
	expect(shown.map((reason) => reason.eventId)).toEqual(['8', '3', '1']);
	expect(shown.map((reason) => reason.author)).toEqual(['@rae', 'user_a', '@rae']);
	expect(reviewFeedback(reasons, 'boxes', undefined).map((r) => r.eventId)).toContain('2');
	expect(() => decodeReasons({})).toThrow();
	expect(() => decodeReasons([{ eventId: 1 }])).toThrow();
});
