import { describe, expect, it } from 'vitest';
import { decodeQueueChoices, decodeWorkAvailability } from './decode.js';
import { workspace } from '../strings/en.js';
import fixture from '../../../../../crates/labello-contract/fixtures/queue-choices.json';

it('identifies the exact pass and reports available, last-workflow and review counts separately', () => {
	const choices = decodeQueueChoices({
		...fixture,
		workflows: [
			{ ...fixture.workflows[0], leadingPass: 'objects' },
			{ ...fixture.workflows[0], lastWorkflowImages: 3 }
		]
	});
	const next = choices.workflows.find(
		(row) => row.taskId === choices.suggestedTaskId && row.leadingPass === choices.suggestedPass
	)!;
	expect(workspace.switchSuggestion.switchTo(next.name, next.leadingPass)).toBe(
		'Switch to Pose, Overview'
	);
	expect(choices.suggestionReason).toBe('lastWorkflow');
	expect(next).toMatchObject({ availableImages: 12, lastWorkflowImages: 3, needsReviewNext: 12 });
	expect(
		decodeQueueChoices({ ...fixture, suggestionReason: undefined }).suggestionReason
	).toBeUndefined();
	expect(() => decodeQueueChoices({ ...fixture, suggestionReason: 'unknown' })).toThrow();
});

it('rejects partial, unknown or unmatched switch targets and impossible counts', () => {
	for (const change of [
		{ suggestedTaskId: null },
		{ suggestedPass: null },
		{ suggestedPass: 'later' },
		{ suggestedPass: 'objects' },
		{ suggestedTaskId: 'other' },
		{ workflows: [{ ...fixture.workflows[0], lastWorkflowImages: 13 }] },
		{ workflows: [{ ...fixture.workflows[0], availableImages: 0 }] }
	]) {
		expect(() => decodeQueueChoices({ ...fixture, ...change })).toThrow();
	}
	expect(
		decodeQueueChoices({ ...fixture, suggestedTaskId: null, suggestedPass: null }).suggestedPass
	).toBeNull();
});

it('keeps the active suggestion identity for retries, never for exhaustion', () => {
	const active = { ...fixture, exhausted: false, suggestionId: 'offer-1' };
	expect(decodeQueueChoices(active).suggestionId).toBe('offer-1');
	expect(() => decodeQueueChoices({ ...active, exhausted: true })).toThrow();
	expect(() => decodeQueueChoices({ ...active, suggestionId: 42 })).toThrow();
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
