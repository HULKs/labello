import { describe, expect, it } from 'vitest';
import { decodeQueueChoices, decodeWorkAvailability } from './decode.js';
import fixture from '../../../../../crates/labello-contract/fixtures/queue-choices.json';

it('retains the recommendation reason separately from availability and review demand', () => {
	const choices = decodeQueueChoices(fixture);
	expect(choices.suggestionReason).toBe('lastWorkflow');
	expect(choices.workflows.find((row) => row.taskId === choices.suggestedTaskId)).toMatchObject({
		availableImages: 12,
		lastWorkflowImages: 12,
		needsReviewNext: 12
	});
	expect(
		decodeQueueChoices({ ...fixture, suggestionReason: undefined }).suggestionReason
	).toBeUndefined();
	expect(() => decodeQueueChoices({ ...fixture, suggestionReason: 'unknown' })).toThrow();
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
