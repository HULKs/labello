import { describe, expect, it } from 'vitest';
import {
	recordedBoxObjectResponses,
	recordedCommandOutcomes,
	recordedWorkspaceResponses
} from '#lib/api/contract.js';
import { ContractMismatch, decodeCommandOutcome, decodeErrorEnvelope } from '#lib/api/decode.js';
import {
	decodeRecordedCommands,
	decodeRecordedResponses,
	decodeRecordedWorkspace,
	recorded,
	recordedCommands,
	recordedWork
} from './fixtures.js';

describe('recorded box-object responses', () => {
	it('decode into the generated contract types', () => {
		expect(recorded.claimed.outcome).toBe('claimed');
		expect(recorded.claimed.revision).toMatch(/^[0-9a-f]{64}$/);
		expect(recorded.blocked.reason).toBe('workflowDisabled');
		expect(recorded.conflict.code).toBe('conflict');
		expect(recorded.errorEnvelope.code).toBe('forbidden');
		expect(recorded.duplicateReceipt.eventId).toMatch(/^evt_/);
	});

	it('fail loudly when the wire format drifts', () => {
		const drifted = structuredClone(recordedBoxObjectResponses) as Record<string, unknown>;
		drifted.blocked = { outcome: 'blocked', reason: 'somethingNew' };
		expect(() => decodeRecordedResponses(drifted)).toThrow(ContractMismatch);
		drifted.blocked = { outcome: 'claimed' };
		expect(() => decodeRecordedResponses(drifted)).toThrow(ContractMismatch);
	});

	it('decode structured field errors and reject unknown error codes', () => {
		const validation = {
			code: 'validation',
			message: 'Invalid request',
			requestId: 'request-1',
			fieldErrors: [{ path: 'expectedRevision', code: 'invalid', params: { max: '64' } }]
		};
		expect(decodeErrorEnvelope(validation)).toEqual(validation);
		expect(() =>
			decodeErrorEnvelope({ ...validation, fieldErrors: [{ field: 'x', message: 'y' }] })
		).toThrow(ContractMismatch);
		expect(() =>
			decodeErrorEnvelope({
				...validation,
				fieldErrors: [{ path: 'x', code: 'invalid', params: { max: 64 } }]
			})
		).toThrow(ContractMismatch);
		expect(() => decodeErrorEnvelope({ ...validation, code: 'invalidRequest' })).toThrow(
			ContractMismatch
		);
	});

	it('decode the recorded workspace and command responses', () => {
		expect(recordedWork.claimed.item).toMatchObject({ writable: true, generation: '1' });
		expect(recordedWork.otherTab.item).toMatchObject({ writable: false, generation: '1' });
		expect(recordedWork.otherTab.item.editor?.blocked).toEqual(['ownedByAnotherWorkspace']);
		expect(recordedWork.takeover.generation).toBe('2');
		expect(recordedCommands.committed.receipt.operationId).toBe('skip');
		expect(recordedCommands.confirmedRetry.next).toEqual({ outcome: 'retryLater' });
		expect(recordedCommands.requiresUpgradedDataset.reason).toBe('requiresUpgradedDataset');
	});

	it('retains the saved discovery ID for the next edit', () => {
		const base = recordedCommands.committed;
		expect(decodeCommandOutcome({ ...base, discoveryId: 'pose-1' })).toMatchObject({
			outcome: 'committed',
			discoveryId: 'pose-1'
		});
		expect(() => decodeCommandOutcome({ ...base, discoveryId: 7 })).toThrow(ContractMismatch);
	});

	it('decodes the source pose while preserving the leased box identity', () => {
		const fixture = structuredClone(recordedWorkspaceResponses) as {
			claimed: { item: { editor: Record<string, unknown> } };
		};
		const point = { name: 'tip', slot: { state: 'positioned', x: 0.2, y: 0.3 } };
		const source = {
			boxAnnotationId: 'box-id',
			boxVersion: 2,
			skeletonAnnotationId: 'pose-id',
			skeletonVersion: 1,
			keypoints: [point],
			edges: []
		};
		const suggestion = {
			suggestionId: 'prediction',
			classId: 'ball',
			geometry: { kind: 'box', x: 0, y: 0, width: 1, height: 1 },
			confidence: 0.76
		};
		const editor = fixture.claimed.item.editor;
		Object.assign(editor, {
			capabilities: [
				'revisitGuide',
				'reconcileCompanion',
				'createDiscovery',
				'editDiscovery',
				'removeDiscovery'
			],
			companionGuides: [source],
			suggestions: [suggestion]
		});
		const decoded = decodeRecordedWorkspace(fixture).claimed.item.editor;
		expect(decoded?.companionGuides).toEqual([source]);
		expect(decoded?.suggestions[0]?.confidence).toBe(0.76);
		for (const confidence of [0, 1]) {
			suggestion.confidence = confidence;
			expect(decodeRecordedWorkspace(fixture).claimed.item.editor?.suggestions[0]?.confidence).toBe(
				confidence
			);
		}
		for (const confidence of [-0.1, 1.75]) {
			suggestion.confidence = confidence;
			expect(() => decodeRecordedWorkspace(fixture)).toThrow(ContractMismatch);
		}
		suggestion.confidence = 0.76;
		for (const field of ['boxVersion', 'skeletonVersion'] as const) {
			source[field] = 0xffff_ffff;
			expect(
				decodeRecordedWorkspace(fixture).claimed.item.editor?.companionGuides?.[0]?.[field]
			).toBe(source[field]);
			for (const invalid of [-0.5, 0, 1.5, 0x1_0000_0000]) {
				source[field] = invalid;
				expect(() => decodeRecordedWorkspace(fixture)).toThrow(ContractMismatch);
			}
			source[field] = 1;
		}
		for (const state of ['positioned', 'occluded']) {
			point.slot.state = state;
			for (const axis of ['x', 'y'] as const) {
				point.slot[axis] = 3;
				expect(() => decodeRecordedWorkspace(fixture)).toThrow(ContractMismatch);
				point.slot[axis] = -0.5;
				expect(() => decodeRecordedWorkspace(fixture)).toThrow(ContractMismatch);
				point.slot[axis] = 1;
			}
		}
		point.slot.state = 'unknown';
		expect(() => decodeRecordedWorkspace(fixture)).toThrow(ContractMismatch);
	});

	it('requires the exact captured layout of every pose in a workspace', () => {
		const fixture = structuredClone(recordedWorkspaceResponses) as {
			claimed: { item: { editor: Record<string, unknown> } };
		};
		const editor = fixture.claimed.item.editor;
		const template = {
			revision: 'current',
			keypoints: ['snout'],
			allowHidden: true,
			allowAbsent: true,
			required: [],
			edges: []
		};
		const old = { ...template, revision: 'old', keypoints: ['nose', 'tail'] };
		const geometry = {
			kind: 'pose',
			templateRevision: 'old',
			slots: [{ state: 'absent' }, { state: 'unanswered' }]
		};
		Object.assign(editor, {
			kindId: 'skeleton',
			template,
			annotations: [{ annotationId: 'a', version: 1, classId: 'pixel', geometry }]
		});
		expect(() => decodeRecordedWorkspace(fixture)).toThrow(ContractMismatch);
		editor.historicalTemplates = [old];
		expect(decodeRecordedWorkspace(fixture).claimed.item.editor?.historicalTemplates).toEqual([
			old
		]);
		editor.historicalTemplates = [old, old];
		expect(() => decodeRecordedWorkspace(fixture)).toThrow(ContractMismatch);
		editor.historicalTemplates = [old];
		geometry.slots.pop();
		expect(() => decodeRecordedWorkspace(fixture)).toThrow(ContractMismatch);
	});

	it('reject workspace drift: unsafe generations and unknown editor blocks', () => {
		const drifted = structuredClone(recordedWorkspaceResponses) as {
			takeover: { generation: unknown };
			otherTab: { item: { editor: { blocked: unknown[] } } };
		};
		drifted.takeover.generation = 2;
		expect(() => decodeRecordedWorkspace(drifted)).toThrow(ContractMismatch);
		drifted.takeover.generation = '2';
		drifted.otherTab.item.editor.blocked = ['somethingNew'];
		expect(() => decodeRecordedWorkspace(drifted)).toThrow(ContractMismatch);
		const commands = structuredClone(recordedCommandOutcomes) as Record<string, unknown>;
		commands.committed = { outcome: 'committed' };
		expect(() => decodeRecordedCommands(commands)).toThrow(ContractMismatch);
	});
});
