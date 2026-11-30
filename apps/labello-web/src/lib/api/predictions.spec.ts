import { expect, it } from 'vitest';
import { predictionSelectionFixture, type PredictionDryRun } from './contract.js';

it('identifies the selected workflow, affected scope and run when generation is paused', () => {
	const { selection, dryRun } = predictionSelectionFixture;
	const [workflowId] = selection.workflowIds;
	if (!workflowId) throw new Error('Missing selected workflow');
	expect(dryRun.workflows).toEqual([
		{
			workflowId,
			total: 0,
			reusable: 0,
			blockers: ['paused'],
			pausedScope: { workflowId, configId: 'model' },
			runId: 'managed-40fad305-dc7b-4813-9f74-b9b81bc35f52'
		}
	] satisfies PredictionDryRun['workflows']);
});
