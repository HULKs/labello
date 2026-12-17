import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { LabelloApi } from '#lib/api/client.js';
import { MemoryDrafts } from '#lib/test/memory-drafts.js';
import { WorkCoordinator } from './coordinator.svelte.js';

/**
 * Workflow commands reach the coordinator only through the action registry,
 * so every control that sends one passes the activation gate (all clear, one
 * fresh press). A component that calls a command directly, as Retry once did,
 * fails here.
 */
const commands = [
	'start',
	'checkAgain',
	'reload',
	'confirm',
	'decide',
	'previous',
	'retryDecision',
	'refreshDiscovery',
	'restoreDiscovery',
	'takeOver',
	'retrySave',
	'retryProtection',
	'continueWithoutProtection',
	'retryRecovery',
	'continueWithoutRecovery',
	'retryDeviceSave',
	'discardRestored',
	'resolveConflict',
	'copyStranded',
	'discardStranded'
] as const;
/** Members that read state or report the route and account; they send nothing. */
const reads = [
	'view',
	'draft',
	'status',
	'selection',
	'isActive',
	'ownsWorkspace',
	'workspaceFor',
	'canReopenReview',
	'viewFor',
	'draftFor',
	'editable',
	'canQueuePlacement',
	'hasUnsavedInput',
	'leavingLosesInput',
	'state',
	'barrierState',
	'stranded',
	'strandedText',
	'recoverablePlacement',
	'busy',
	'cleanupPending',
	'follow',
	'suspend',
	'boundaries',
	'upcoming',
	// Queue choices never claim. Stay here only resets the suggestion dwell.
	'queueChoices'
] as const;
/**
 * Members called by the editor and the shell's lifecycle rather than by an
 * activation: a local edit (autosave follows), the navigation, unload and
 * sign-out barriers, and changes to queue depth or page visibility. Queue
 * maintenance can request or return unseen items without making any decision.
 */
const direct = [
	'edit',
	// Adds only to the local draft behind an already activated discovery save.
	'queuePlacement',
	'settle',
	'saveBarrier',
	'prepareSessionChange',
	'resizeQueue',
	'pageHidden',
	'pageRestored'
] as const;

const src = fileURLToPath(new URL('../../', import.meta.url));
const call = new RegExp(`\\b(\\w+)\\.(${commands.join('|')})\\s*\\(`, 'g');
// The text right before a call that sits in an action's run handler:
// `run: () => …`, `run={() => …}`, optionally in a block or behind a guard.
const inRunHandler = /run(?:\s*:\s*|=\{)\s*\(\)\s*=>\s*(?:\{\s*)?(?:[\w.]+\s*&&\s*)?$/;

/** Direct workflow command calls in `text` that no action's run handler wraps. */
function unroutedCalls(text: string): string[] {
	const found: string[] = [];
	for (const match of text.matchAll(call)) {
		const before = text.slice(Math.max(0, match.index - 160), match.index);
		if (!inRunHandler.test(before)) found.push(match[0]);
	}
	return found;
}

function sources(): string[] {
	return (readdirSync(src, { recursive: true }) as string[])
		.filter((path) => /\.(svelte|ts)$/.test(path) && !/\.(spec|test)\.ts$/.test(path))
		.filter((path) => !path.startsWith(join('lib', 'work')))
		.map((path) => join(src, path));
}

describe('workflow command routing', () => {
	it('classifies every coordinator member as a command or a read', () => {
		const work = new WorkCoordinator({} as LabelloApi, {
			drafts: () => new MemoryDrafts(),
			channel: () => undefined
		});
		const members = [
			...Object.keys(work),
			...Object.getOwnPropertyNames(Object.getPrototypeOf(work))
		].filter((name) => name !== 'constructor');
		expect([...members].sort()).toEqual([...commands, ...reads, ...direct].sort());
	});

	it('recognises a direct call and a routed one', () => {
		expect(unroutedCalls('<Button onclick={() => work.confirm(target)}>')).toEqual([
			'work.confirm('
		]);
		expect(unroutedCalls('<X run={() => target && work.reload(target)} />')).toEqual([]);
		expect(unroutedCalls("offerAction('a', { run: () => work.confirm(target) })")).toEqual([]);
		expect(unroutedCalls('run: () => {\n\t\twork.start(requested);')).toEqual([]);
	});

	it('sends workflow commands only from action run handlers', () => {
		const coordinatorUsers = sources().filter((path) =>
			/\buseWork\b|\bWorkCoordinator\b/.test(readFileSync(path, 'utf8'))
		);
		expect(coordinatorUsers.length).toBeGreaterThan(0);
		const offenders = coordinatorUsers.flatMap((path) =>
			unroutedCalls(readFileSync(path, 'utf8')).map((found) => `${relative(src, path)}: ${found}`)
		);
		expect(offenders).toEqual([]);
	});
});
