import { describe, expect, it } from 'vitest';
import {
	recordedBoxObjectResponses,
	recordedCommandOutcomes,
	recordedWorkspaceResponses
} from '#lib/api/contract.js';
import { ContractMismatch, decodeErrorEnvelope } from '#lib/api/decode.js';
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
