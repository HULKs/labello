/**
 * The workbench scenario: a small dataset with box and pose workflows,
 * predictions, approval review and a box-to-pose conversion behind the
 * tab-scoped work routes. Development, component tests and the Playwright
 * journeys use it to drive the real annotation and review workspaces.
 *
 * Server state (drafts, decisions, leases) lives in session storage when the
 * browser has it, so a reload reopens what the "server" saved, as a real
 * one would. Everything here is synthetic; no real image or person appears.
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import type {
	AcquireWorkspaceItem,
	AnnotationCommand,
	AnnotationDraft,
	AnnotationEditor,
	DatasetProgress,
	EditorAnnotation,
	EditorTemplate,
	ErrorEnvelope,
	OriginalDisposition,
	QueueBoundary,
	QueueChoices,
	WorkAvailability,
	WorkKind,
	ReviewChange,
	WorkspaceDeparture,
	WorkspaceItem,
	WorkspaceOutcome,
	WorkspaceTarget
} from '#lib/api/contract.js';
import { recordedReviewWorkspace } from '#lib/api/contract.js';
import { recorded } from './fixtures.js';

const api = (path: string) => `*/api${path}`;

export const workbenchDataset = 'robots';

/** The dataset as the legacy `GET /datasets/{id}` route returns it to a member. */
export const workbenchSchema = {
	schemaVersion: 4,
	datasetId: workbenchDataset,
	name: 'Robot boxes',
	labelClasses: [
		{ classId: 'ball', name: 'Ball', color: '#ff9a2e', description: null },
		{ classId: 'robot', name: 'Robot', color: '#ff5fd2', description: null }
	],
	tasks: [
		{
			taskId: 'ball-boxes',
			name: 'Ball boxes',
			annotationType: 'bounding_box',
			classIds: ['ball'],
			instructions: { title: 'Ball boxes', exampleText: 'Box every ball.', exampleImages: [] },
			skeleton: null,
			review: { workflow: 'none', allowReviewerCorrections: true },
			prelabelConfigIds: [],
			enabled: true
		},
		{
			taskId: 'robot-boxes',
			name: 'Robot boxes',
			annotationType: 'bounding_box',
			classIds: ['robot'],
			instructions: {
				title: 'Robot boxes',
				exampleText: 'Box every robot, including the parts hidden behind others.',
				exampleImages: ['examples/robot-1.png', 'examples/robot-2.png']
			},
			skeleton: null,
			review: { workflow: 'approval', allowReviewerCorrections: true },
			prelabelConfigIds: [],
			enabled: true
		},
		{
			taskId: 'robot-pose',
			name: 'Robot pose',
			annotationType: 'skeleton',
			classIds: ['robot'],
			instructions: {
				title: 'Robot pose',
				exampleText: 'Place every visible joint.',
				exampleImages: []
			},
			skeleton: {
				keypoints: [
					{ name: 'left_hand', required: false },
					{ name: 'head', required: true },
					{ name: 'right_hand', required: false },
					{ name: 'left_foot', required: false },
					{ name: 'right_foot', required: false }
				],
				edges: [
					{ from: 'left_hand', to: 'head' },
					{ from: 'head', to: 'right_hand' },
					{ from: 'head', to: 'left_foot' },
					{ from: 'head', to: 'right_foot' }
				],
				allowHidden: true,
				allowAbsent: true
			},
			review: { workflow: 'approval', allowReviewerCorrections: true },
			prelabelConfigIds: [],
			manualBoxGuideMigration: {
				guideTaskId: 'robot-boxes',
				cardinality: 'oneToOne',
				allowExclusion: true,
				sequence: 'objectsThenOverview'
			},
			enabled: true
		}
	]
};

export const poseTemplate: EditorTemplate = {
	keypoints: ['left_hand', 'head', 'right_hand', 'left_foot', 'right_foot'],
	required: ['head'],
	edges: [
		['left_hand', 'head'],
		['head', 'right_hand'],
		['head', 'left_foot'],
		['head', 'right_foot']
	],
	allowHidden: true,
	allowAbsent: true,
	revision: 'robot-pose-1'
};

const box = (x: number, y: number, width: number, height: number) =>
	({ kind: 'box', x, y, width, height }) as const;

const robot = (annotationId: string, geometry: EditorAnnotation['geometry'], version = 1) => ({
	annotationId,
	classId: 'robot',
	geometry,
	version
});

const unanswered = { state: 'unanswered' } as const;

function editor(overrides: Partial<AnnotationEditor>): AnnotationEditor {
	return {
		annotations: [],
		blocked: [],
		capabilities: [],
		classIds: ['robot'],
		draft: null,
		history: { previous: false, forward: false },
		kindId: 'bounding_box',
		kindRevision: 1,
		preview: { datasetId: workbenchDataset, imageId: '' },
		suggestions: [],
		suppressed: [],
		template: null,
		...overrides
	};
}

const reviewWorkspace = recordedReviewWorkspace as unknown as NonNullable<
	AnnotationEditor['review']
>;

const excludedDisposition: OriginalDisposition = {
	objectGroupId: 'group-10',
	version: 2,
	status: { kind: 'excluded', reason: 'insufficientVisibleFeatures', note: 'Only an arm shows.' }
};

interface Seed {
	id: string;
	queue: string;
	item: Omit<WorkspaceItem, 'assignmentId' | 'generation' | 'revision' | 'writable'>;
}

const queueKey = (taskId: string, kind: string, variant: string) => `${taskId}|${kind}|${variant}`;

function seeds(): Seed[] {
	const objects = (taskId: string) => queueKey(taskId, 'annotation', 'objects');
	const overview = (taskId: string) => queueKey(taskId, 'annotation', 'overview');
	const review = (taskId: string) => queueKey(taskId, 'review', 'overview');
	return [
		{
			id: 'box-annotation',
			queue: objects('robot-boxes'),
			item: {
				imageId: 'frame-1',
				taskId: 'robot-boxes',
				variant: 'objects',
				source: { kind: 'annotation', annotationId: 'robot-1' },
				editor: editor({
					annotations: [
						robot('robot-1', box(0.15, 0.2, 0.12, 0.3)),
						robot('robot-2', box(0.55, 0.25, 0.1, 0.28))
					],
					preview: { datasetId: workbenchDataset, imageId: 'frame-1' }
				})
			}
		},
		{
			id: 'box-prediction',
			queue: objects('robot-boxes'),
			item: {
				imageId: 'frame-2',
				taskId: 'robot-boxes',
				variant: 'objects',
				source: { kind: 'prelabel', suggestionId: 'prediction-1' },
				editor: editor({
					suggestions: [
						{
							suggestionId: 'prediction-1',
							confidence: 0.9,
							classId: 'robot',
							geometry: box(0.4, 0.3, 0.14, 0.32)
						}
					],
					preview: { datasetId: workbenchDataset, imageId: 'frame-2' }
				})
			}
		},
		{
			id: 'box-overview',
			queue: overview('robot-boxes'),
			item: {
				imageId: 'frame-3',
				taskId: 'robot-boxes',
				variant: 'overview',
				source: null,
				editor: editor({
					annotations: [robot('robot-3', box(0.3, 0.3, 0.12, 0.3))],
					preview: { datasetId: workbenchDataset, imageId: 'frame-3' }
				})
			}
		},
		{
			id: 'ball-annotation',
			queue: objects('ball-boxes'),
			item: {
				imageId: 'frame-4',
				taskId: 'ball-boxes',
				variant: 'objects',
				source: { kind: 'annotation', annotationId: 'ball-1' },
				editor: editor({
					classIds: ['ball'],
					annotations: [
						{
							annotationId: 'ball-1',
							classId: 'ball',
							geometry: box(0.48, 0.6, 0.04, 0.05),
							version: 1
						}
					],
					preview: { datasetId: workbenchDataset, imageId: 'frame-4' }
				})
			}
		},
		{
			id: 'pose-annotation',
			queue: objects('robot-pose'),
			item: {
				imageId: 'frame-7',
				taskId: 'robot-pose',
				variant: 'objects',
				source: { kind: 'annotation', annotationId: 'pose-1' },
				editor: editor({
					kindId: 'skeleton',
					template: poseTemplate,
					annotations: [
						robot('pose-1', {
							kind: 'pose',
							templateRevision: poseTemplate.revision,
							slots: [
								unanswered,
								{ state: 'positioned', x: 0.5, y: 0.3 },
								unanswered,
								unanswered,
								unanswered
							]
						})
					],
					preview: { datasetId: workbenchDataset, imageId: 'frame-7' }
				})
			}
		},
		...['group-1', 'group-2'].map((group, index): Seed => ({
			id: `conversion-${group}`,
			queue: objects('robot-pose'),
			item: {
				imageId: 'frame-5',
				taskId: 'robot-pose',
				variant: 'objects',
				source: { kind: 'migration', objectGroupId: group },
				editor: editor({
					kindId: 'skeleton',
					template: poseTemplate,
					guide: {
						annotation: robot(
							`guide-${index + 1}`,
							box(0.2 + index * 0.35, 0.25, 0.12, 0.34),
							index + 1
						),
						deleted: false,
						disposition: { objectGroupId: group, version: 1, status: { kind: 'pending' } },
						frozenGeometry: box(0.2 + index * 0.31, 0.25, 0.12, 0.34),
						frozenVersion: 1,
						outputId: `converted-${index + 1}`,
						// The second box was edited after the conversion started.
						requiresReconciliation: index === 1
					},
					preview: { datasetId: workbenchDataset, imageId: 'frame-5' }
				})
			}
		})),
		{
			id: 'conversion-overview',
			queue: overview('robot-pose'),
			item: {
				imageId: 'frame-6',
				taskId: 'robot-pose',
				variant: 'overview',
				source: null,
				editor: editor({
					kindId: 'skeleton',
					template: poseTemplate,
					preview: { datasetId: workbenchDataset, imageId: 'frame-6' }
				})
			}
		},
		{
			id: 'excluded-review',
			queue: queueKey('robot-pose', 'review', 'objects'),
			item: {
				imageId: 'frame-10',
				taskId: 'robot-pose',
				variant: 'objects',
				source: { kind: 'migration', objectGroupId: 'group-10' },
				editor: editor({
					kindId: 'skeleton',
					template: poseTemplate,
					guide: {
						annotation: robot('guide-10', box(0.4, 0.25, 0.14, 0.4)),
						deleted: false,
						disposition: excludedDisposition,
						frozenGeometry: box(0.4, 0.25, 0.14, 0.4),
						frozenVersion: 1,
						outputId: 'converted-10',
						requiresReconciliation: false
					},
					review: {
						...reviewWorkspace,
						selfReviewException: false,
						dispositions: [excludedDisposition],
						operations: reviewWorkspace.operations.map((operation) =>
							operation.action === 'submitCorrection' ? { ...operation, blocked: null } : operation
						)
					},
					preview: { datasetId: workbenchDataset, imageId: 'frame-10' }
				})
			}
		},
		{
			id: 'box-review',
			queue: review('robot-boxes'),
			item: {
				imageId: 'frame-8',
				taskId: 'robot-boxes',
				variant: 'overview',
				source: null,
				editor: editor({
					annotations: [
						robot('robot-8', box(0.25, 0.2, 0.12, 0.3), 2),
						robot('robot-9', box(0.6, 0.3, 0.1, 0.25))
					],
					review: {
						...reviewWorkspace,
						selfReviewException: false,
						// Inspect returned an approved image: the approval stays in force meanwhile.
						effectiveDecision: 'approved',
						returnReasons: [
							{
								action: 'inspectionReturn',
								actorUserId: 'inspector',
								reason: 'The left robot’s box cuts off its arm.',
								timestamp: '2026-01-02T09:30:00+00:00'
							}
						],
						operations: reviewWorkspace.operations.map((operation) =>
							operation.action === 'submitCorrection' ? { ...operation, blocked: null } : operation
						)
					},
					preview: { datasetId: workbenchDataset, imageId: 'frame-8' }
				})
			}
		},
		{
			id: 'pose-review',
			queue: review('robot-pose'),
			item: {
				imageId: 'frame-9',
				taskId: 'robot-pose',
				variant: 'overview',
				source: null,
				editor: editor({
					kindId: 'skeleton',
					template: poseTemplate,
					annotations: [
						robot('pose-9', {
							kind: 'pose',
							templateRevision: poseTemplate.revision,
							slots: [
								{ state: 'absent' },
								{ state: 'positioned', x: 0.45, y: 0.25 },
								{ state: 'positioned', x: 0.55, y: 0.45 },
								{ state: 'occluded', x: 0.42, y: 0.8 },
								{ state: 'positioned', x: 0.52, y: 0.82 }
							]
						})
					],
					// No other reviewer is available: the submitter reviews their own pose.
					review: { ...reviewWorkspace, selfReviewException: true },
					preview: { datasetId: workbenchDataset, imageId: 'frame-9' }
				})
			}
		}
	];
}

interface ItemState {
	draft: AnnotationDraft | null;
	review: { changes: ReviewChange[]; comment: string | null } | null;
	done: boolean;
	holder: string | null;
	sequence: number;
	generation: number;
	/** Skips move an item to the back of its queue. */
	order: number;
}

interface Remembered {
	body: string;
	answer: unknown;
}

interface WorkbenchState {
	items: Record<string, ItemState>;
	commands: AnnotationCommand[];
	operations: Record<string, Remembered>;
	workspaces: number;
	confirmedIn?: string;
	suggestionId?: string;
}

const storageKey = 'labello.dev.workbench';

function fresh(): WorkbenchState {
	return {
		items: Object.fromEntries(
			seeds().map((seed, order) => [
				seed.id,
				{ draft: null, review: null, done: false, holder: null, sequence: 0, generation: 1, order }
			])
		),
		commands: [],
		operations: {},
		workspaces: 0
	};
}

function load(): WorkbenchState {
	try {
		const raw = globalThis.sessionStorage?.getItem(storageKey);
		if (raw) return JSON.parse(raw) as WorkbenchState;
	} catch {
		// A fresh workbench is fine.
	}
	return fresh();
}

export interface WorkbenchControls {
	/** Every work command the server accepted, in order. */
	commands(): AnnotationCommand[];
	/** Turn on "Continue with other workflows". */
	continueWithOtherWorkflows: boolean;
	/** Start over: every item reserved by nobody, nothing decided. */
	reset(): void;
}

const hex = (value: number) => value.toString(16).padStart(32, '0');

const conflictEnvelope: ErrorEnvelope = recorded.conflict;

export function workbenchHandlers(controls: WorkbenchControls): HttpHandler[] {
	const all = seeds();
	let state = load();
	const save = () => {
		try {
			globalThis.sessionStorage?.setItem(storageKey, JSON.stringify(state));
		} catch {
			// Without storage the workbench lasts for this load.
		}
	};
	controls.commands = () => state.commands;
	controls.reset = () => {
		state = fresh();
		save();
	};

	const seedOf = (id: string) => all.find((seed) => seed.id === id)!;
	const assignmentOf = (id: string) => `tab_${id}-${state.items[id]!.generation}`;
	const byAssignment = (assignmentId: string) =>
		all.find((seed) => assignmentOf(seed.id) === assignmentId);
	const revision = (id: string) =>
		hex(state.items[id]!.sequence) + hex(state.items[id]!.generation);

	function projection(id: string, writable: boolean): WorkspaceItem {
		const seed = seedOf(id);
		const item = state.items[id]!;
		const base = seed.item.editor!;
		const review = base.review && {
			...base.review,
			changes: item.review?.changes ?? [],
			comment: item.review?.comment ?? null
		};
		return {
			...seed.item,
			assignmentId: assignmentOf(id),
			generation: String(item.generation),
			revision: revision(id),
			writable,
			editor: {
				...base,
				draft: item.draft,
				review,
				blocked: writable ? [] : ['ownedByAnotherWorkspace']
			}
		};
	}

	function next(queue: string, workspace: string, exclude: string[] = []): WorkspaceOutcome {
		const open = all
			.filter((seed) => seed.queue === queue && !state.items[seed.id]!.done)
			.filter((seed) => !exclude.includes(assignmentOf(seed.id)))
			.sort((a, b) => state.items[a.id]!.order - state.items[b.id]!.order);
		// Like the server: this workspace's item first, then one another tab of
		// this account holds (shown read-only with Take over), then a free one.
		const mine = open.find((seed) => state.items[seed.id]!.holder === workspace);
		const held = open.find((seed) => state.items[seed.id]!.holder);
		const chosen = mine ?? held ?? open[0];
		if (!chosen) return { outcome: 'empty' };
		const item = state.items[chosen.id]!;
		item.holder ??= workspace;
		save();
		return { outcome: 'claimed', item: projection(chosen.id, item.holder === workspace) };
	}

	const conflict = () => HttpResponse.json(conflictEnvelope, { status: 409 });
	const holds = (target: WorkspaceTarget) => {
		const seed = byAssignment(target.item.assignmentId);
		const item = seed && state.items[seed.id];
		return item && !item.done && item.holder === target.workspaceToken ? seed : undefined;
	};

	function choices(boundary: QueueBoundary): QueueChoices {
		const { selection } = boundary;
		const workflows = workbenchSchema.tasks.flatMap((task) =>
			(['objects', 'overview'] as const).flatMap((leadingPass) => {
				const queue = queueKey(task.taskId, selection.kind, leadingPass);
				const open = all.filter((seed) => seed.queue === queue && !state.items[seed.id]!.done);
				const images = new Set(open.map((seed) => seed.item.imageId)).size;
				if (!images) return [];
				return [
					{
						taskId: task.taskId,
						name: task.name,
						leadingPass,
						availableImages: images,
						lastWorkflowImages: images,
						needsReviewNext:
							selection.kind === 'annotation' && task.review.workflow === 'approval' ? images : 0,
						estimatedYield: images
					}
				];
			})
		);
		const exhausted = !workflows.some(
			(row) => row.taskId === selection.taskId && row.leadingPass === selection.variant
		);
		const candidate =
			workflows.find(
				(row) => row.taskId === selection.taskId && row.leadingPass !== selection.variant
			) ?? workflows.find((row) => row.taskId !== selection.taskId);
		// The small scenario uses one confirmed assignment as its dwell.
		const suggest =
			!boundary.stayHere && (exhausted || state.confirmedIn === selection.workspaceToken)
				? candidate
				: undefined;
		return {
			workflows,
			...(suggest && !exhausted && { suggestionId: state.suggestionId }),
			suggestedTaskId: suggest?.taskId ?? null,
			suggestedPass: suggest?.leadingPass ?? null,
			suggestionReason: suggest ? (exhausted ? 'lastWorkflow' : 'higherYield') : null,
			exhausted,
			continueWithOtherWorkflows: controls.continueWithOtherWorkflows
		};
	}

	/** Every listed pass with an unfinished seed is open; the rest have nothing to confirm. */
	function availability(kind: WorkKind): WorkAvailability {
		return {
			passes: workbenchSchema.tasks.flatMap((task) =>
				(['objects', 'overview'] as const).map((pass) => {
					const queue = queueKey(task.taskId, kind, pass);
					const available = all.some((seed) => seed.queue === queue && !state.items[seed.id]!.done);
					return {
						taskId: task.taskId,
						pass,
						available,
						...(available
							? {}
							: {
									reason:
										kind === 'review'
											? ('nothingAwaitingReview' as const)
											: pass === 'objects'
												? ('noObjects' as const)
												: ('annotationFinished' as const)
								}),
						history: false
					};
				})
			)
		};
	}

	return [
		http.get(api(`/datasets/${workbenchDataset}`), () => HttpResponse.json(workbenchSchema)),
		http.get(api(`/datasets/${workbenchDataset}/work-availability`), ({ request }) =>
			HttpResponse.json(
				availability(
					new URL(request.url).searchParams.get('kind') === 'review' ? 'review' : 'annotation'
				)
			)
		),
		http.get(api(`/datasets/${workbenchDataset}/images/:imageId/review-submitters`), ({ params }) =>
			HttpResponse.json(
				all.flatMap(({ item }) => {
					const review = item.editor?.review;
					if (!review || item.imageId !== params.imageId) return [];
					return [
						{
							imageId: item.imageId,
							taskId: item.taskId,
							userId: review.selfReviewException ? 'scenario-admin' : 'scenario-annotator',
							githubLogin: null,
							githubUserId: null
						}
					];
				})
			)
		),
		http.get(api(`/datasets/${workbenchDataset}/images/:imageId/reasons`), ({ params }) =>
			params.imageId === 'frame-4'
				? new HttpResponse(null, { status: 500 })
				: HttpResponse.json(
						params.imageId === 'frame-1'
							? [
									{
										eventId: 'reason-1',
										timestamp: '2026-01-02T09:30:00+00:00',
										action: 'reviewer_correction',
										actorUserId: 'reviewer',
										author: { githubLogin: 'rae', githubUserId: null },
										taskId: 'robot-boxes',
										annotationId: 'robot-1',
										text: 'The box leaves out the raised arm.',
										currentRound: true,
										superseded: false
									}
								]
							: []
					)
		),
		http.get(api(`/datasets/${workbenchDataset}/progress`), () =>
			HttpResponse.json({
				status: 'ready',
				sample: {
					revision: '1',
					sampledAt: '2026-01-01T00:00:00Z',
					indexedImages: 96,
					enabledWorkflows: 3,
					completeImages: 31,
					outsideFullCoverage: 6,
					unknownImages: 0,
					noEnabledWorkflows: 0,
					remainingHistogram: [31, 28, 19, 12],
					nextActionBreakdown: {
						labelingOnly: 40,
						reviewOnly: 9,
						mixed: 10,
						waitingForPreparation: 0,
						needsRepair: 0
					},
					lastBlockers: {}
				}
			} satisfies DatasetProgress)
		),
		http.post(api('/workspaces'), () => {
			state.workspaces += 1;
			save();
			return HttpResponse.json({ workspaceToken: `workbench-workspace-${state.workspaces}` });
		}),
		http.post(api('/work/acquire'), async ({ request }) => {
			const { selection, excludedAssignmentIds } = (await request.json()) as AcquireWorkspaceItem;
			const queue = queueKey(selection.taskId, selection.kind, selection.variant);
			return HttpResponse.json(next(queue, selection.workspaceToken, excludedAssignmentIds));
		}),
		http.post(api('/work/queue-choices'), async ({ request }) => {
			const boundary = (await request.json()) as QueueBoundary;
			if (
				boundary.dismissedSuggestionId &&
				boundary.dismissedSuggestionId === state.suggestionId &&
				state.confirmedIn === boundary.selection.workspaceToken
			) {
				// Dismissing starts a new dwell; the same workflow may be suggested after it.
				state.confirmedIn = undefined;
				save();
			}
			return HttpResponse.json(choices(boundary));
		}),
		http.post(api('/work/display'), async ({ request }) => {
			const target = (await request.json()) as WorkspaceTarget;
			const seed = holds(target);
			if (!seed || target.generation !== String(state.items[seed.id]!.generation))
				return conflict();
			state.items[seed.id]!.sequence += 1;
			save();
			return HttpResponse.json(projection(seed.id, true));
		}),
		http.post(api('/work/takeover'), async ({ request }) => {
			const target = (await request.json()) as WorkspaceTarget;
			const seed = byAssignment(target.item.assignmentId);
			const item = seed && state.items[seed.id];
			if (!seed || !item || item.done || target.generation !== String(item.generation))
				return conflict();
			item.generation += 1;
			item.holder = target.workspaceToken;
			item.sequence += 1;
			save();
			return HttpResponse.json({
				assignmentId: assignmentOf(seed.id),
				generation: String(item.generation)
			});
		}),
		http.post(api('/work/command'), async ({ request }) => {
			const text = await request.text();
			const command = JSON.parse(text) as AnnotationCommand;
			const remembered = state.operations[command.operationId];
			if (remembered) {
				if (remembered.body !== text) return conflict();
				const answer = remembered.answer as { outcome: string };
				return HttpResponse.json(
					answer.outcome === 'confirmed' ? { ...answer, next: { outcome: 'retryLater' } } : answer
				);
			}
			const seed = holds(command.target);
			if (!seed || command.expectedRevision !== revision(seed.id)) return conflict();
			const item = state.items[seed.id]!;
			const receipt = {
				operationId: command.operationId,
				eventId: `workbench-event-${state.commands.length + 1}`
			};
			const { intent } = command;
			const queue = seed.queue;
			const workspace = command.target.workspaceToken;
			let answer: Record<string, unknown>;
			switch (intent.kind) {
				case 'saveDraft':
					item.draft = intent.draft;
					item.sequence += 1;
					answer = { outcome: 'committed', receipt };
					break;
				case 'saveReviewDraft':
					item.review = { changes: intent.changes, comment: intent.comment ?? null };
					item.sequence += 1;
					answer = { outcome: 'committed', receipt };
					break;
				case 'resetItem':
					item.draft = null;
					item.review = null;
					item.sequence += 1;
					answer = { outcome: 'committed', receipt };
					break;
				case 'skip':
					state.confirmedIn = undefined;
					if (intent.draft) item.draft = intent.draft;
					item.holder = null;
					item.sequence += 1;
					item.order = Math.max(...Object.values(state.items).map((entry) => entry.order)) + 1;
					answer = { outcome: 'committed', receipt };
					break;
				case 'previous':
				case 'forward':
					answer = { outcome: 'blocked', reason: 'historyBoundary' };
					break;
				case 'leave':
					item.holder = null;
					answer = { outcome: 'committed', receipt };
					break;
				case 'approveUnchanged':
				case 'submitCorrection':
					item.done = true;
					item.holder = null;
					item.sequence += 1;
					state.confirmedIn = workspace;
					state.suggestionId = receipt.eventId;
					answer = { outcome: 'reviewed', receipt, requiredNextPass: null };
					break;
				default:
					// confirm, confirmSuggestion, confirmSuggestionDeletion, resolveGuide
					item.done = true;
					item.holder = null;
					item.sequence += 1;
					state.confirmedIn = workspace;
					state.suggestionId = receipt.eventId;
					answer = { outcome: 'confirmed', receipt, next: next(queue, workspace) };
			}
			state.commands.push(command);
			state.operations[command.operationId] = { body: text, answer };
			save();
			return HttpResponse.json(answer);
		}),
		http.post(api('/work/leave'), async ({ request }) => {
			const departure = (await request.json()) as WorkspaceDeparture;
			for (const item of Object.values(state.items))
				if (item.holder === departure.workspaceToken) item.holder = null;
			save();
			return HttpResponse.json(null);
		}),
		http.post(api('/work/release'), async ({ request }) => {
			const target = (await request.json()) as WorkspaceTarget;
			const seed = holds(target);
			if (!seed) return conflict();
			state.items[seed.id]!.holder = null;
			save();
			return HttpResponse.json(null);
		})
	];
}
