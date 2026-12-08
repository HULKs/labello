import { describe, expect, it } from 'vitest';
import type { QueueChoices } from './contract.js';
import { decodeQueueChoices, decodeWorkAvailability } from './decode.js';
import { queueChoices } from '../strings/en.js';
import fixture from '../../../../../crates/labello-contract/fixtures/queue-choices.json';

it('uses the server’s last-workflow count and downstream review demand', () => {
	const workflows = fixture.workflows.map((row) => {
		if (row.leadingPass !== 'overview') throw new Error('Expected Overview');
		return { ...row, leadingPass: 'overview' as const };
	});
	const choices = { ...fixture, workflows } satisfies QueueChoices;
	const next = choices.workflows.find((row) => row.taskId === choices.suggestedTaskId)!;
	expect(queueChoices.switchTo(next.name)).toBe('Switch to Pose');
	expect(next.needsReviewNext).toBe(12);
	expect(queueChoices.lastWorkflow(next.lastWorkflowImages)).toBe(
		'On 12 available images, this is the last workflow.'
	);
});

it('retains the exact previous review for an unavailable pass', () => {
	const previousReview = { imageId: 'image-one', assignmentId: 'review-one' };
	expect(decodeQueueChoices({ ...fixture, previousReview }).previousReview).toEqual(previousReview);
	expect(decodeQueueChoices(fixture).previousReview).toBeUndefined();
	expect(() =>
		decodeQueueChoices({ ...fixture, previousReview: { imageId: 'image-one' } })
	).toThrow();
});

describe('work availability', () => {
	it('keeps a reason the client does not know yet as unavailable and drops reasons on open passes', () => {
		expect(
			decodeWorkAvailability({
				passes: [
					{
						taskId: 't',
						pass: 'objects',
						available: false,
						reason: 'futureReason',
						history: false
					},
					{ taskId: 't', pass: 'overview', available: true, reason: 'noObjects', history: false }
				]
			})
		).toEqual({
			passes: [
				{ taskId: 't', pass: 'objects', available: false, reason: 'unavailable', history: false },
				{ taskId: 't', pass: 'overview', available: true, history: false }
			]
		});
		expect(() =>
			decodeWorkAvailability({ passes: [{ taskId: 't', pass: 'later', available: true }] })
		).toThrow();
	});
});
