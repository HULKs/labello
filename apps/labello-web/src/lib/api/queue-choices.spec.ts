import { expect, it } from 'vitest';
import type { QueueChoices } from './contract.js';
import { decodeQueueChoices } from './decode.js';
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
