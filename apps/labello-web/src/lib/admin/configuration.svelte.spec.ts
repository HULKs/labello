import { describe, expect, it, vi } from 'vitest';
import type { Configuration, FieldError } from '#lib/api/contract.js';
import type { ApiResult } from '#lib/api/settle.js';
import {
	changesBetween,
	newId,
	pointEnds,
	problems,
	reapply,
	removeClass,
	removePoint,
	renamePoint,
	valueAt
} from './configuration.js';
import { ConfigurationEditor } from './configuration-editor.svelte.js';
import { stagedDrafts } from './recovery.js';

const base = (): Configuration => ({
	expectedRevision: 'r1',
	name: 'Training',
	imageRoots: ['images'],
	labelClasses: [
		{ classId: 'ball', name: 'Ball', color: '#ff9a2e', description: null },
		{ classId: 'robot', name: 'Robot', color: '#ff5fd2', description: null }
	],
	tasks: [
		{
			taskId: 'robot-pose',
			name: 'Robot pose',
			annotationType: 'skeleton',
			classIds: ['robot'],
			instructions: { title: 'Pose', exampleText: '', exampleImages: [] },
			skeleton: {
				keypoints: [
					{ name: 'head', required: true },
					{ name: 'foot', required: false }
				],
				edges: [{ from: 'head', to: 'foot' }],
				allowHidden: true,
				allowAbsent: true
			},
			reviewWorkflow: 'approval',
			prelabelConfigIds: [],
			manualBoxGuideMigration: null,
			enabled: true
		}
	],
	members: { admin: ['data_admin'], kim: ['annotator'] },
	preloadQueueSize: 2,
	historyDepth: 5,
	maxPendingOverviews: null,
	switchDwell: 8,
	boundingBoxVisibility: { iouThreshold: 0.9 },
	prelabelConfigs: []
});
const edited = (edit: (config: Configuration) => void, revision = 'r1') => {
	const config = { ...base(), expectedRevision: revision };
	edit(config);
	return config;
};

describe('configuration changes', () => {
	it('reapplies field by field, keeps both people’s work and lets mine win a tie', () => {
		const mine = edited((config) => {
			config.name = 'Mine';
			config.labelClasses[0]!.color = '#ffe45c';
			config.members.kim = ['annotator', 'reviewer'];
			config.switchDwell = 4;
		});
		const theirs = edited((config) => {
			config.name = 'Theirs';
			config.labelClasses[0]!.name = 'Match ball';
			config.labelClasses.push({ classId: 'post', name: 'Post', color: '#7ccbff' });
			config.members.lee = ['annotator'];
			config.historyDepth = 9;
		}, 'r2');
		const result = reapply(base(), mine, theirs);
		expect(result).toMatchObject({
			expectedRevision: 'r2',
			name: 'Mine',
			switchDwell: 4,
			historyDepth: 9,
			members: { kim: ['annotator', 'reviewer'], lee: ['annotator'], admin: ['data_admin'] }
		});
		expect(result.labelClasses).toMatchObject([
			{ classId: 'ball', name: 'Match ball', color: '#ffe45c' },
			{ classId: 'robot' },
			{ classId: 'post' }
		]);
	});

	it('keeps removals on either side', () => {
		const mine = edited((config) => delete config.members.kim);
		const theirs = edited((config) => config.labelClasses.splice(0, 1), 'r2');
		const result = reapply(base(), mine, theirs);
		expect(Object.keys(result.members)).toEqual(['admin']);
		expect(result.labelClasses.map((entry) => entry.classId)).toEqual(['robot']);
	});

	it('names every changed field with both values', () => {
		const after = edited((config) => {
			config.members.kim = [];
			config.labelClasses[0]!.color = '#ffe45c';
			config.tasks[0]!.skeleton!.keypoints.reverse();
			config.maxPendingOverviews = '32';
		});
		expect(changesBetween(base(), after).map((change) => [change.subject, change.field])).toEqual([
			['', 'maxPendingOverviews'],
			['kim', 'roles'],
			['Ball', 'color'],
			['Robot pose', 'skeleton']
		]);
	});

	it('checks what the server would refuse, at its paths', () => {
		const codes = (config: Configuration) =>
			problems(config).map((error) => `${error.path} ${error.code}`);
		expect(codes(base())).toEqual([]);
		expect(
			codes(
				edited((config) => {
					config.name = ' ';
					config.switchDwell = 33;
					config.maxPendingOverviews = '0';
					config.imageRoots = ['../other'];
					config.labelClasses[1]!.color = 'teal';
					config.tasks[0]!.skeleton!.keypoints[1]!.name = 'head';
					config.members.kim = ['adjudicator'];
				})
			)
		).toEqual([
			'name required',
			'imageRoots[0] invalidPath',
			'switchDwell outOfRange',
			'maxPendingOverviews outOfRange',
			'labelClasses[1].color classColor.syntax',
			'tasks[0].skeleton.keypoints[1].name duplicateName',
			'members["kim"] unsupportedRole'
		]);
		expect(valueAt(base(), 'members["kim"]')).toEqual(['annotator']);
		expect(valueAt(base(), 'tasks[0].skeleton.keypoints[1].name')).toBe('foot');
	});

	it('keeps references together when points and classes change', () => {
		const config = base();
		const layout = config.tasks[0]!.skeleton!;
		renamePoint(layout, 0, 'nose');
		expect(layout.edges).toEqual([{ from: 'nose', to: 'foot' }]);
		// Typing "nose2" passes through "nose", another point's name.
		const ends = pointEnds(layout, 1);
		for (const name of ['nos', 'nose', 'nose2']) renamePoint(layout, 1, name, ends);
		expect(layout.edges).toEqual([{ from: 'nose', to: 'nose2' }]);
		removePoint(layout, 1);
		expect(layout.edges).toEqual([]);
		removeClass(config, 'robot');
		expect(config.tasks[0]).toMatchObject({ classIds: [], enabled: false });
		expect(newId('Goal Post!', ['goal-post'])).toBe('goal-post-2');
	});
});

describe('configuration editor', () => {
	function setup(current = base()) {
		const server = { current, next: [] as ApiResult<Configuration>[], sent: [] as Configuration[] };
		const held = new Map<string, string>();
		const storage = {
			get length() {
				return held.size;
			},
			key: (at: number) => [...held.keys()][at] ?? null,
			getItem: (key: string) => held.get(key) ?? null,
			setItem: (key: string, value: string) => void held.set(key, value),
			removeItem: (key: string) => void held.delete(key)
		} as Storage;
		const open = () =>
			new ConfigurationEditor(
				'robots',
				{
					read: () => Promise.resolve({ ok: true, value: structuredClone(server.current) }),
					save: (_, body) => {
						server.sent.push(body);
						const next = server.next.shift();
						if (next) return Promise.resolve(next);
						server.current = { ...body, expectedRevision: `${body.expectedRevision}+` };
						return Promise.resolve({ ok: true, value: structuredClone(server.current) });
					}
				},
				stagedDrafts('admin', 'robots', () => storage)
			);
		return { server, open, held };
	}
	const refused = (status: number, fieldErrors: FieldError[]): ApiResult<Configuration> => ({
		ok: false,
		failure: {
			kind: 'rejected',
			status,
			envelope: {
				code: status === 409 ? 'conflict' : 'validation',
				message: '',
				requestId: 'test',
				fieldErrors
			}
		} as Extract<ApiResult<Configuration>, { ok: false }>['failure']
	});

	it('shows a refused color with its fix until the color changes, then saves', async () => {
		const { server, open } = setup();
		const editor = open();
		editor.receive(base());
		editor.staged!.labelClasses[0]!.color = '#22c55e';
		const path = 'labelClasses[0].color';
		server.next.push(
			refused(400, [{ path, code: 'classColor.grassHue', params: { nearest: '#0dcaa9' } }])
		);
		expect(await editor.save()).toBe(false);
		expect(editor.errorAt(path)?.params.nearest).toBe('#0dcaa9');
		editor.staged!.labelClasses[0]!.color = '#0dcaa9';
		expect(editor.errorAt(path)).toBeUndefined();
		expect(await editor.save()).toBe(true);
		expect(editor.dirty).toBe(false);
		expect(editor.baseline?.expectedRevision).toBe('r1+');
	});

	it('keeps an unanswered save open through a refusal, and reads what is saved on discard', async () => {
		const { server, open } = setup();
		const editor = open();
		editor.receive(base());
		editor.staged!.switchDwell = 4;
		server.next.push({ ok: false, failure: { kind: 'unreachable' } }, refused(403, []));
		await editor.save();
		await editor.save();
		expect(editor.unsure).toBe(true);
		// The first save had worked after all.
		server.current = edited((config) => (config.switchDwell = 4), 'r2');
		editor.discard();
		await vi.waitFor(() => expect(editor.unsure).toBe(false));
		expect(editor.staged).toMatchObject({ expectedRevision: 'r2', switchDwell: 4 });
	});

	it('waits for reapply or discard when someone else saved first', async () => {
		const { server, open } = setup();
		const editor = open();
		editor.receive(base());
		editor.staged!.switchDwell = 4;
		server.current = edited((config) => (config.name = 'Theirs'), 'r2');
		server.next.push(refused(409, []));
		await editor.save();
		expect(editor.conflict?.name).toBe('Theirs');
		editor.reapply();
		expect(editor.staged).toMatchObject({ name: 'Theirs', switchDwell: 4 });
		await editor.save();
		expect(server.sent.at(-1)).toMatchObject({ expectedRevision: 'r2', switchDwell: 4 });
	});

	it('restores every staged field only when accepted, on what is saved by then', async () => {
		const { server, open, held } = setup();
		const first = open();
		first.receive(base());
		first.staged!.members.kim = ['annotator', 'reviewer'];
		first.staged!.switchDwell = 3;
		first.protect();

		server.current = edited((config) => (config.historyDepth = 7), 'r2');
		const second = open();
		second.receive(server.current);
		expect(second.dirty).toBe(false);
		expect(second.recovered).toBeTruthy();
		await second.restore();
		expect(second.staged).toMatchObject({
			switchDwell: 3,
			historyDepth: 7,
			members: { kim: ['annotator', 'reviewer'] }
		});
		second.discard();
		expect(held.size).toBe(0);
	});

	it('keeps one record for each tab, and deletes only what was saved or discarded', async () => {
		const { open, held } = setup();
		const first = open();
		const second = open();
		first.receive(base());
		second.receive(base());
		first.staged!.switchDwell = 3;
		first.protect();
		second.staged!.historyDepth = 9;
		second.protect();
		expect(held.size).toBe(2);

		// Saving or undoing in one tab leaves the other's record alone.
		expect(await second.save()).toBe(true);
		expect(held.size).toBe(1);
		second.staged!.name = 'Typo';
		second.protect();
		second.discard();
		expect(held.size).toBe(1);

		// A third tab decides about the record it was shown, not a later one.
		const third = open();
		third.receive(base());
		expect(third.recovered?.staged.switchDwell).toBe(3);
		first.staged!.switchDwell = 4;
		first.protect();
		third.discardRecovered();
		expect(held.size).toBe(1);

		// Discarded elsewhere, the changes still open here are kept again.
		const fourth = open();
		fourth.receive(base());
		expect(fourth.recovered?.staged.switchDwell).toBe(4);
		const [key] = held.keys();
		fourth.discardRecovered();
		expect(held.size).toBe(0);
		first.removed(key!);
		expect(held.size).toBe(1);
	});

	it('offers restored changes once, and forgets every record behind them when saved', async () => {
		const { open, held } = setup();
		const first = open();
		first.receive(base());
		first.staged!.switchDwell = 3;
		first.protect();
		first.close();
		const second = open();
		second.receive(base());
		await second.restore();
		second.staged!.switchDwell = 5;
		second.protect();
		second.close();
		const third = open();
		third.receive(base());
		expect(third.recovered?.staged.switchDwell).toBe(5);
		await third.restore();
		expect(await third.save()).toBe(true);
		expect(held.size).toBe(0);
	});
});
