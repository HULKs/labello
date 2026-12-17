<script lang="ts">
	import { BoxEditor } from '#lib/canvas/tools/box/editor.svelte.js';
	import { untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { destinationPath } from '#lib/navigation/paths.js';
	import {
		Ban,
		BookOpen,
		Check,
		ChevronLeft,
		Eraser,
		Eye,
		EyeOff,
		Fullscreen,
		Hand,
		LocateFixed,
		MapPinOff,
		PanelLeft,
		PanelRight,
		Redo2,
		ScanSearch,
		SkipForward,
		Trash2,
		Undo2,
		X
	} from '@lucide/svelte';
	import type {
		ExclusionCategory,
		OriginalDisposition,
		QueueChoices,
		WorkKind,
		WorkspaceItem
	} from '#lib/api/contract.js';
	import type { ActionId } from '#lib/actions/catalog.js';
	import { offerAction, useActions } from '#lib/actions/registry.svelte.js';
	import { offerEditingActions, offerViewportActions } from '#lib/canvas/actions.svelte.js';
	import ComparisonCanvas from '#lib/canvas/compare/ComparisonCanvas.svelte';
	import ComparisonToggle from '#lib/canvas/compare/ComparisonToggle.svelte';
	import {
		comparisonScene,
		objectBounds,
		type ChangeEntry,
		type ComparisonScene
	} from '#lib/canvas/compare/scene.js';
	import { ComparisonState, offerComparisonActions } from '#lib/canvas/compare/state.svelte.js';
	import { comparisonTool } from '#lib/canvas/compare/tool.js';
	import { bundledEditors, editingFor } from '#lib/canvas/editors/registry.js';
	import type { Rect } from '#lib/canvas/geometry.js';
	import { slotToWire } from '#lib/canvas/tools/pose/codec.js';
	import { ImageSource, type ImageFetch } from '#lib/canvas/image-source.svelte.js';
	import { offerPoseActions } from '#lib/canvas/tools/pose/actions.svelte.js';
	import { PoseEditor } from '#lib/canvas/tools/pose/editor.svelte.js';
	import { templateCatalog, projectionTemplates } from '#lib/canvas/tools/pose/template.js';
	import type { EditingTool } from '#lib/canvas/types.js';
	import { ViewportController } from '#lib/canvas/viewport.svelte.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import OfferedActionButton from '#lib/components/actions/OfferedActionButton.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Drawer } from '#lib/components/ui/drawer/index.js';
	import ProgressTouchline from '#lib/components/stats/ProgressTouchline.svelte';
	import { createRendererPalette } from '#lib/design/palette.js';
	import { findFeedback } from '#lib/feedback/feedback.svelte.js';
	import {
		canvas as canvasCopy,
		guide as guideCopy,
		pose as poseCopy,
		start,
		unfinishedPose,
		work as copy,
		workspace
	} from '#lib/strings/en.js';
	import {
		baselineOf,
		drawsSame,
		itemContent,
		sameContent,
		type Displayed,
		type WorkContent
	} from '#lib/work/content.js';
	import {
		sameSelection,
		type DisplayedItem,
		type ItemIdentity,
		type WorkCoordinator,
		type WorkflowSelection
	} from '#lib/work/coordinator.svelte.js';
	import { failureNotice } from '#lib/work/failure.js';
	import {
		commentLimit,
		hasCorrection,
		localProposal,
		proposedDispositions,
		reviewBlock,
		utf8Length,
		withDisposition
	} from '#lib/work/review.js';
	import { fillViewport } from '#lib/work/fill-viewport.js';
	import { workflowQuery } from '#lib/work/route.js';
	import { annotationChanges, sceneFor, withChanges } from '#lib/work/scene/index.js';
	import { datasetQueries, type WorkspaceReads } from '#lib/work/workspace-data.svelte.js';
	import { taskById } from '#lib/api/dataset-schema.js';
	import { reviewFeedback } from '#lib/api/reasons.js';
	import DispositionList from './DispositionList.svelte';
	import ExcludeDialog from './ExcludeDialog.svelte';
	import GuidePanel from './GuidePanel.svelte';
	import OutcomeNotice from './OutcomeNotice.svelte';
	import ReasonList from './ReasonList.svelte';
	import ReviewPanel from './ReviewPanel.svelte';
	import SaveStatus from './SaveStatus.svelte';
	import StrandedChanges from './StrandedChanges.svelte';
	import SwitchSuggestion from './SwitchSuggestion.svelte';
	import TutorialDialog from './TutorialDialog.svelte';
	import ImageConversion from './ImageConversion.svelte';
	import { discoveryCommand, rapidDiscovery } from '#lib/work/discoveries.js';
	import {
		workflowFocus,
		observeFocus,
		predictionConfidence,
		companionsFor,
		pendingCompanions
	} from '#lib/work/display-context.js';
	import WorkCanvas from './WorkCanvas.svelte';
	import WorkFeedback from './WorkFeedback.svelte';
	import WorkflowChooser from './WorkflowChooser.svelte';
	import WorkflowPanel from './WorkflowPanel.svelte';
	import ReviewSubmitter from './ReviewSubmitter.svelte';
	import WorkInspector from './WorkInspector.svelte';

	/**
	 * The annotation and review workspace (packages 32 and 33): Workflow panel,
	 * context bar, the kind's editor on the canvas, Inspector and the decision
	 * bar with one primary decision. Every decision is a catalogue action that
	 * calls the work coordinator; every edit goes to the coordinator's draft
	 * through `WorkCanvas`. Nothing here names an annotation kind.
	 */
	let {
		work,
		kind,
		datasetId,
		selection,
		imageFetch,
		reads
	}: {
		work: WorkCoordinator;
		kind: WorkKind;
		datasetId: string;
		selection: WorkflowSelection | undefined;
		/** How the claimed image is fetched; the same-origin API by default. */
		imageFetch?: ImageFetch;
		/** The dataset reads; the shell's queries by default. */
		reads?: WorkspaceReads;
	} = $props();

	const feedback = findFeedback();
	const actions = useActions();
	const wide = new MediaQuery('min-width: 1288px');
	const compact = new MediaQuery('max-width: 599.98px');
	/** The annotated image on screen, whose review feedback is read. */
	const feedbackImage = $derived.by(() => {
		if (kind !== 'annotation') return undefined;
		const shows = work.viewFor(selection);
		if (shows.kind === 'readOnly') return shows.item.imageId;
		return shows.kind === 'claimed' && shows.displayed ? shows.item.imageId : undefined;
	});
	// svelte-ignore state_referenced_locally
	const data =
		reads ??
		datasetQueries(
			() => datasetId,
			() => feedbackImage,
			() => kind,
			// The picker rechecks while no item is on screen.
			() => {
				const shows = work.viewFor(selection).kind;
				return shows !== 'claimed' && shows !== 'readOnly';
			}
		);
	const schema = $derived(data.schema.data);
	const focusWindow = $derived(
		kind === 'annotation' && data.focus?.isSuccess
			? workflowFocus(data.focus.data ?? undefined, datasetId)
			: undefined
	);
	let focus = $state<ReturnType<typeof workflowFocus>>();
	$effect(() =>
		observeFocus(
			focusWindow,
			data.focus?.dataUpdatedAt,
			(active) => (focus = active),
			() => {
				void data.focus?.refetch();
			}
		)
	);

	// --- what the route shows ---------------------------------------------------

	const view = $derived(work.viewFor(selection));
	const draft = $derived(work.draftFor(selection));
	const started = $derived(work.isActive(selection));
	$effect(() => {
		const size = schema?.preloadQueueSize;
		const route = selection;
		if (route && started && schema?.datasetId === route.datasetId && size !== undefined) {
			untrack(() => void work.resizeQueue(route, size));
		}
	});
	const claimed = $derived(view.kind === 'claimed' ? view : undefined);
	const readOnly = $derived(view.kind === 'readOnly' ? view : undefined);
	const shown = $derived<WorkspaceItem | undefined>(claimed?.item ?? readOnly?.item);
	const target = $derived<ItemIdentity | undefined>(
		shown && selection
			? { selection, imageId: shown.imageId, assignmentId: shown.assignmentId }
			: undefined
	);
	const confirmation = $derived(claimed?.confirmation);
	const pass = $derived(selection?.variant ?? 'objects');
	const task = $derived(taskById(schema, selection?.taskId));
	const tasks = $derived(
		(schema?.tasks ?? []).filter(
			(entry) => entry.enabled && (kind === 'annotation' || entry.review === 'approval')
		)
	);
	const visible = $derived(!!shown && !!selection && (!!readOnly || !!claimed?.displayed));
	const editorProjection = $derived(shown?.editor ?? undefined);
	const heard = $derived(
		kind === 'annotation' && selection
			? reviewFeedback(
					data.reasons?.data,
					selection.taskId,
					shown?.source?.kind === 'annotation' ? shown.source.annotationId : undefined
				)
			: []
	);

	// --- editor resolution: the projection's kind against the server's manifest ---

	const kindId = $derived(editorProjection?.kindId);
	const editing = $derived.by(() => {
		if (!kindId) return undefined;
		const manifest = data.capabilities.data;
		if (manifest) return editingFor(manifest, kindId);
		const bundled = bundledEditors.find(
			(module) => module.key.id === kindId && module.key.revision === editorProjection?.kindRevision
		);
		return bundled ? { status: 'editable' as const, editor: bundled } : undefined;
	});
	const module = $derived(
		editing?.status === 'editable'
			? editing.editor
			: bundledEditors.find((entry) => entry.key.id === kindId)
	);
	const adapter = $derived(sceneFor(kindId));
	const kindReadOnly = $derived(!!kindId && editing?.status !== 'editable');

	const palette = $derived(
		createRendererPalette(
			schema?.classes.map((entry) => ({
				id: entry.classId,
				name: entry.name,
				color: entry.color
			})) ?? (editorProjection?.classIds ?? []).map((id) => ({ id, name: id }))
		)
	);
	const className = (id: string) => palette.byId.get(id)?.name;
	const labels = (slotId: string) => slotId.replaceAll('_', ' ');

	const editable = $derived(work.editable(target) && !kindReadOnly);
	const local = $derived<WorkContent | undefined>(
		draft?.local ?? (shown ? itemContent(shown, kind)?.server : undefined)
	);

	// --- image and viewport --------------------------------------------------------

	// svelte-ignore state_referenced_locally
	const source = new ImageSource({ fetch: imageFetch });
	const controller = new ViewportController(focusTarget);
	let editor = $state.raw<EditingTool | undefined>();
	let displayed = $state.raw<Displayed | undefined>();
	let canvas = $state<{ reset(original: WorkContent): void; focusTarget(): Rect | undefined }>();
	const poseEditor = $derived(editor instanceof PoseEditor ? editor : undefined);
	let showSuppressed = $state(false);
	let newClass = $state<string | undefined>();

	/** A resize can wrap the notice actions after the browser scrolled to the focused one. */
	function keepNoticeFocusVisible(panel: HTMLElement) {
		const reveal = () => {
			panel
				.querySelector<HTMLElement>(':focus')
				?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		};
		const observer = new ResizeObserver(reveal);
		observer.observe(panel);
		panel.addEventListener('focusin', reveal);
		return {
			destroy() {
				observer.disconnect();
				panel.removeEventListener('focusin', reveal);
			}
		};
	}

	/**
	 * The server can display the next assignment before its preview decodes.
	 * Keep the last decoded picture and its geometry together, without input,
	 * through acquisition, display and loading within this workflow.
	 */
	interface Surface {
		selection: WorkflowSelection;
		item: WorkspaceItem;
		local: WorkContent;
		module: NonNullable<typeof module>;
		adapter: NonNullable<typeof adapter>;
		comparison: typeof activeComparison;
	}
	let lastSurface = $state.raw<Surface | undefined>();
	const live = $derived.by((): Surface | undefined => {
		if (!visible || !selection || !shown || !module || !adapter || !local) return undefined;
		return { selection, item: shown, local, module, adapter, comparison: activeComparison };
	});
	const decoded = $derived(visible && shown && source.shows({ datasetId, imageId: shown.imageId }));
	const transitioning = $derived(
		view.kind === 'acquiring' || (claimed && !claimed.displayed) || (live && !decoded)
	);
	const held = $derived(
		transitioning &&
			started &&
			lastSurface &&
			sameSelection(lastSurface.selection, selection) &&
			source.shows({ datasetId, imageId: lastSurface.item.imageId })
			? lastSurface
			: undefined
	);
	const surface = $derived(held ?? live);
	$effect(() => {
		if (live && decoded) lastSurface = live;
		else if (!held) lastSurface = undefined;
	});

	$effect(() => {
		const imageId = visible ? shown?.imageId : undefined;
		untrack(() => {
			if (imageId) void source.load({ datasetId, imageId });
		});
	});
	// The pictures of the items reserved next, once this one is on screen.
	$effect(() => {
		const next = started && source.phase === 'ready' ? work.upcoming : undefined;
		const opening = claimed && !claimed.displayed ? claimed.item.imageId : undefined;
		untrack(() => {
			if (next)
				source.preload(
					(opening ? [opening, ...next] : next).map((imageId) => ({ datasetId, imageId }))
				);
		});
	});
	$effect(() => () => source.dispose());
	$effect(() => {
		// Overview starts fitted even when it reuses the last Objects image.
		// Keep the same view through edits, saves and detail swaps within a pass.
		const image = source.shown;
		controller.setImage(source.original, image ? `${pass}/${image.imageId}` : undefined);
	});
	// New objects default to the workflow's first class.
	$effect(() => {
		const classes = task?.classIds ?? editorProjection?.classIds ?? [];
		if (!newClass || !classes.includes(newClass)) newClass = classes[0];
	});

	// --- decisions ---------------------------------------------------------------------

	const protecting = $derived(
		draft?.protection === 'reading' ||
			draft?.protection === 'readFailed' ||
			!!draft?.conflict ||
			draft?.recovery === 'scanning' ||
			draft?.recovery === 'failed'
	);
	/**
	 * The object on screen, when it is the current work item in its current
	 * version on its own decoded image. Every decision is made on this.
	 */
	const seen = $derived<DisplayedItem | undefined>(
		decoded &&
			target &&
			shown &&
			displayed &&
			displayed.datasetId === datasetId &&
			displayed.imageId === shown.imageId &&
			displayed.assignmentId === shown.assignmentId &&
			displayed.baseline === baselineOf(shown)
			? { ...target, baseline: displayed.baseline }
			: undefined
	);
	/** Nothing of this item will appear, so the only way on is past it. */
	const undrawable = $derived(
		visible && (!module || !adapter || !local || source.phase === 'failed')
	);
	/** The item Skip and Previous move past: seen, or impossible to see. */
	const passable = $derived<DisplayedItem | undefined>(
		seen ?? (undrawable && target && shown ? { ...target, baseline: baselineOf(shown) } : undefined)
	);
	const canPass = $derived(
		!!passable &&
			!!claimed?.displayed &&
			!protecting &&
			confirmation?.kind !== 'sending' &&
			// A lost answer leaves one command: Retry of that decision.
			confirmation?.kind !== 'unreachable' &&
			confirmation?.kind !== 'refreshDiscovery' &&
			confirmation?.kind !== 'conflict'
	);
	const canDecide = $derived(canPass && !!seen);
	const sending = $derived(confirmation?.kind === 'sending');

	const objectCount = $derived.by(() => {
		if (!editorProjection || !local) return 0;
		return withChanges(editorProjection.annotations, annotationChanges(local)).annotations.length;
	});
	// --- review: corrections, blockers, comparison -------------------------------------

	const review = $derived(kind === 'review' ? (editorProjection?.review ?? undefined) : undefined);
	const comparison = new ComparisonState('proposed');
	const comparing = $derived(!!review && comparison.mode !== 'proposed');
	/** A reviewer's typed corrections, like drawn ones, are to the visible proposal. */
	const correctable = $derived(editable && !!seen && !comparing);
	const reviewChanged = $derived(hasCorrection(local));
	const reviewComment = $derived(local?.kind === 'review' ? (local.comment ?? '') : '');
	const commentTooLong = $derived(utf8Length(reviewComment) > commentLimit);
	const reviewBlocked = $derived(
		review
			? reviewBlock(review, reviewChanged ? 'submitCorrection' : 'approveUnchanged')
			: undefined
	);
	// --- conversion: one source box at a time, then the whole image --------------------

	let picked = $state<{ assignment: string; output: string; version: number }>();
	const imageConversion = $derived(editorProjection?.conversion);
	const cleanOverview = $derived(
		kind === 'annotation' &&
			pass === 'overview' &&
			correctable &&
			canDecide &&
			!editorProjection?.guide &&
			local?.kind === 'overview' &&
			local.changes.length === 0
	);
	const guideNumbers = $derived(
		new Map(
			imageConversion?.guides.map((guide, index) => [guide.disposition.objectGroupId, index + 1])
		)
	);
	const canPick = $derived(
		kind === 'review' &&
			pass === 'overview' &&
			correctable &&
			!sending &&
			!!review?.operations.some((operation) => operation.action === 'submitCorrection') &&
			!reviewBlock(review, 'submitCorrection')
	);
	const overviewGuide = $derived(
		shown && picked?.assignment === shown.assignmentId && kind === 'review' && pass === 'overview'
			? imageConversion?.guides.find(
					(g) =>
						g.outputId === picked?.output &&
						g.disposition.version === picked.version &&
						g.disposition.status.kind === 'excluded' &&
						!g.deleted &&
						!g.requiresReconciliation
				)
			: undefined
	);
	function pickGuide(id: string) {
		const g = imageConversion?.guides.find((g) => g.outputId === id);
		if (canPick && shown && g) {
			comparison.set('proposed');
			picked = { assignment: shown.assignmentId, output: id, version: g.disposition.version };
		}
	}
	const guide = $derived(editorProjection?.guide ?? undefined);
	/** The annotator's item is one source box to pose or exclude. */
	const converting = $derived(kind === 'annotation' && !!guide);
	const isPrediction = $derived(shown?.source?.kind === 'prelabel');
	// The pinned layout can differ from the current workflow definition.
	const singlePointConversion = $derived(
		!!(guide || imageConversion || task?.guideTaskId) &&
			poseEditor?.activeTemplate?.slots.length === 1
	);
	$effect.pre(() => {
		if (!poseEditor) return;
		if (singlePointConversion) {
			poseEditor.absenceDisabledReason = converting
				? guideCopy.singlePoint
				: unfinishedPose.noPoint;
			return;
		}
		poseEditor.absenceDisabledReason =
			schema?.datasetId !== datasetId
				? poseCopy.absenceUnavailable
				: schema.supportsNotPresent
					? undefined
					: poseCopy.absenceUpgrade;
	});
	/** Why the object or image can't be decided yet, beside the decision. */
	const unfinished = $derived.by(() => {
		if (converting && guide?.deleted) return guideCopy.deleted;
		const reason = local ? adapter?.unfinished?.(local) : undefined;
		return reason && converting && singlePointConversion ? guideCopy.singlePoint : reason;
	});
	const proposals = $derived(proposedDispositions(local));
	const dispositions = $derived(
		(review?.dispositions ?? []).toSorted(
			(a, b) =>
				(guideNumbers.get(a.objectGroupId) ?? Infinity) -
				(guideNumbers.get(b.objectGroupId) ?? Infinity)
		)
	);
	let excluding = $state(false);
	let exclusionChoice = $state.raw<
		{ reason: ExclusionCategory; note: string | null } | undefined
	>();
	let exclusionProblem = $state<string | undefined>();
	let excluded = $state.raw<OriginalDisposition | undefined>();
	const exclusion = $derived.by(() => {
		const proposed = excluded && proposals.get(excluded.objectGroupId);
		if (proposed?.kind === 'exclude') return proposed;
		return excluded?.status.kind === 'excluded' ? excluded.status : undefined;
	});

	function askToExclude(disposition: OriginalDisposition | undefined) {
		excluded = disposition;
		excluding = !!disposition;
	}

	// The reason was for the box on screen: it never reaches the next one.
	$effect(() => {
		void [shown?.imageId, shown?.assignmentId];
		untrack(() => (excluding = false));
	});

	function proposeDisposition(
		disposition: OriginalDisposition,
		replacement: Parameters<typeof withDisposition>[2]
	) {
		if (local?.kind === 'review')
			work.edit(target, withDisposition(local, disposition, replacement));
	}

	const discoveryOverview = $derived(
		kind === 'annotation' && shown?.variant === 'overview' && !!imageConversion && !guide
	);
	const pendingDiscovery = $derived(
		discoveryOverview && local?.kind === 'overview' ? local.changes[0] : undefined
	);
	const discoveryAction = $derived(
		pendingDiscovery?.kind === 'remove'
			? 'removeDiscovery'
			: pendingDiscovery?.kind === 'edit'
				? 'editDiscovery'
				: 'saveDiscovery'
	);
	const queuing = $derived(discoveryOverview && work.canQueuePlacement(seen));
	$effect(() => {
		const tool = editor;
		const revision = shown?.editor?.template?.revision;
		if (!(tool instanceof PoseEditor) || !queuing || !revision) return;
		tool.onBlank = (annotationId, point, image) => {
			const slot = slotToWire({ state: 'positioned', point }, image);
			if (slot && newClass)
				work.queuePlacement(seen, {
					kind: 'add',
					annotationId,
					classId: newClass,
					geometry: { kind: 'pose', templateRevision: revision, slots: [slot] }
				});
		};
		return () => {
			tool.onBlank = undefined;
		};
	});
	let rapidPlacement: ReturnType<typeof rapidDiscovery>;
	function editCanvas(content: WorkContent) {
		if (!correctable) return;
		const rapid = discoveryOverview && seen && shown && rapidDiscovery(shown, local, content);
		work.edit(target, content);
		if (rapid && canDecide) {
			rapidPlacement = rapid;
			try {
				actions.activate(discoveryAction);
			} finally {
				rapidPlacement = undefined;
			}
		}
	}
	const linked = $derived(kind === 'annotation' && seen && shown ? companionsFor(shown) : []);
	const pendingBoxes = $derived(linked.length && shown ? pendingCompanions(shown, local) : []);
	const selectedBox = $derived(editor instanceof BoxEditor ? editor.selectedId : undefined);
	const selectedPending = $derived(
		pendingBoxes.find(({ box }) => box.annotationId === selectedBox)?.box
	);
	const nextBox = $derived(pass === 'overview' ? pendingBoxes[0]?.box : undefined);
	const savedBoxes = $derived(!!draft && draft.sequence <= draft.serverSequence);
	offerAction('nextCompanionGuide', {
		enabled: () => canDecide && !!nextBox && !selectedPending && savedBoxes,
		run: () => {
			if (!(editor instanceof BoxEditor) || !nextBox) return;
			editor.select(nextBox.annotationId);
			controller.focus(canvas?.focusTarget());
		}
	});
	const primary = $derived<ActionId>(
		kind === 'review'
			? reviewChanged
				? 'submitCorrection'
				: 'approve'
			: nextBox
				? 'nextCompanionGuide'
				: linked.length && !pendingBoxes.length
					? 'submitAndNext'
					: pendingDiscovery
						? discoveryAction
						: converting
							? 'saveObject'
							: pass === 'overview' && task?.guideTaskId
								? 'submitImage'
								: pass === 'overview'
									? objectCount === 0
										? 'confirmNoObjects'
										: task?.review === 'approval'
											? 'submitAndNext'
											: 'confirmAndNext'
									: 'confirmAndNext'
	);
	const primaries: ActionId[] = [
		'saveObject',
		'submitImage',
		'confirmAndNext',
		'submitAndNext',
		'confirmNoObjects',
		'approve',
		'submitCorrection'
	];
	const canConclude = $derived(
		canDecide &&
			!pendingBoxes.length &&
			(!pendingDiscovery || (!!shown && !!discoveryCommand(shown, pendingDiscovery))) &&
			!reviewBlocked &&
			!unfinished &&
			!(kind === 'review' && reviewChanged && commentTooLong)
	);
	for (const id of primaries) {
		offerAction(id, {
			run: () => work.confirm(seen),
			enabled: () => canConclude && primary === id
		});
	}
	for (const id of ['saveDiscovery', 'editDiscovery', 'removeDiscovery'] as const) {
		offerAction(id, {
			run: () =>
				pendingDiscovery &&
				work.decide(seen, {
					kind: 'saveDiscovery',
					localId: rapidPlacement?.saving ?? pendingDiscovery.annotationId,
					next: rapidPlacement?.next
				}),
			enabled: () => canConclude && primary === id
		});
	}
	// Y and N decide directly through the same guards as the primary decision.
	offerAction('acceptReviewObject', {
		run: () => work.confirm(seen),
		enabled: () => canConclude && primary === 'approve'
	});
	offerAction('rejectReviewObject', {
		run: () => work.confirm(seen),
		// On poses N marks a point Not present; a refused mark must never submit instead.
		enabled: () => canConclude && primary === 'submitCorrection' && !poseEditor
	});
	offerAction('acceptSuggestion', {
		run: () => work.confirm(seen),
		enabled: () => canConclude && isPrediction
	});
	offerAction('discardSuggestion', {
		run: () => work.decide(seen, { kind: 'deleteSuggestion' }),
		enabled: () => canDecide && isPrediction
	});
	offerAction('excludeObject', {
		run: () => askToExclude(kind === 'review' ? dispositions[0] : guide?.disposition),
		// In Overview a reviewer picks the box from the list in the Inspector.
		enabled: () =>
			kind === 'review' ? correctable && dispositions.length === 1 : canDecide && converting
	});
	const choosing = $derived(excluding && !!exclusionChoice);
	// svelte-ignore state_referenced_locally
	offerAction(
		'confirmExclusion',
		kind === 'review'
			? {
					run: () => {
						if (excluded && exclusionChoice)
							proposeDisposition(excluded, { kind: 'exclude', ...exclusionChoice });
						excluding = false;
					},
					enabled: () => choosing && correctable,
					disabledReason: () => exclusionProblem
				}
			: {
					run: () => {
						work.decide(seen, { kind: 'exclude', ...exclusionChoice! });
						excluding = false;
					},
					enabled: () => choosing && canDecide,
					disabledReason: () => exclusionProblem
				}
	);
	offerAction('previous', {
		run: () => work.previous(selection, passable),
		enabled: () =>
			(started && work.canReopenReview) || (canPass && !!editorProjection?.history.previous)
	});
	offerAction('skip', {
		run: () => work.decide(passable, { kind: 'skip' }),
		enabled: () => canPass
	});
	offerAction('reset', {
		run: () => draft && canvas?.reset(draft.original),
		enabled: () => correctable && !!draft && !drawsSame(draft.local, draft.original)
	});

	// --- editing and view actions ------------------------------------------------

	const templates = $derived.by(() => {
		return templateCatalog(projectionTemplates(editorProjection, labels));
	});
	const reviewScene = $derived.by((): ComparisonScene | undefined => {
		const original = source.original;
		if (!decoded || !review || !editorProjection || !original) return undefined;
		return comparisonScene(
			{
				originals: editorProjection.annotations,
				guideNumbers,
				review: localProposal(
					editorProjection.annotations,
					review,
					local,
					imageConversion?.guides ?? (guide ? [guide] : [])
				)
			},
			{ original, templates },
			className
		);
	});
	let compareFocus = $state<string>();
	const activeComparison = $derived(
		comparing && reviewScene
			? { scene: reviewScene, mode: comparison.mode, focusId: compareFocus }
			: undefined
	);

	const compareTool = comparisonTool(() => ({
		scene: reviewScene ?? { objects: [], changes: [] },
		mode: comparison.mode,
		focusId: compareFocus
	}));
	offerComparisonActions(() => (review && seen ? comparison : undefined));
	// Each assignment opens on its own proposal, even on the same image.
	$effect(() => {
		void shown?.assignmentId;
		untrack(() => {
			comparison.set('proposed');
			compareFocus = undefined;
		});
	});

	function showChange(change: ChangeEntry) {
		compareFocus = change.objectId;
		const object = reviewScene?.objects.find((candidate) => candidate.id === change.objectId);
		const bounds = object && objectBounds(object);
		if (bounds) controller.focus(bounds);
		if (change.objectId && !comparing)
			(editor as { select?(id: string): void } | undefined)?.select?.(change.objectId);
	}

	function setComment(comment: string | null) {
		if (local?.kind !== 'review') return;
		work.edit(target, { ...local, comment });
	}

	function focusTarget() {
		return comparing ? compareTool.focusTarget : canvas?.focusTarget();
	}

	offerViewportActions(controller, {
		focusTarget,
		source: () => source
	});
	// A comparison covers the proposal without unloading it or its undo history.
	const inspected = $derived(seen && !comparing ? editor : undefined);
	const editingPose = $derived(inspected instanceof PoseEditor ? inspected : undefined);
	offerEditingActions(() => inspected);
	offerPoseActions(() => editingPose);
	const showAddPose = $derived(
		kind === 'annotation' && pass === 'overview' && correctable && !!editingPose?.newTemplate
	);
	offerAction('addMissingObject', {
		run: () => editingPose?.startPose(),
		enabled: () => showAddPose && !unfinished && !!editingPose?.canStartPose,
		disabledReason: () => unfinished
	});
	offerAction('deletePose', {
		run: () => editingPose?.deletePose(),
		enabled: () => !!editingPose?.canDeletePose
	});
	offerAction('showSuppressed', {
		run: () => (showSuppressed = !showSuppressed),
		enabled: () => !!editorProjection?.suppressed.length
	});

	// --- panels ------------------------------------------------------------------------

	let workflowOpen = $state(false);
	let inspectorOpen = $state(false);
	let workflowCollapsed = $state(false);
	let inspectorCollapsed = $state(true);
	let workflowToggle = $state<HTMLButtonElement | null>(null);
	let inspectorToggle = $state<HTMLButtonElement | null>(null);
	offerAction('toggleWorkflowPanel', {
		run: () => {
			if (wide.current) workflowCollapsed = !workflowCollapsed;
			else workflowOpen = !workflowOpen;
		}
	});
	offerAction('toggleInspectorPanel', {
		run: () => {
			if (wide.current) inspectorCollapsed = !inspectorCollapsed;
			else inspectorOpen = !inspectorOpen;
		},
		enabled: () => !!shown
	});

	let tutorialOpen = $state(false);
	offerAction('openTutorial', { run: () => (tutorialOpen = true), enabled: () => !!task });

	// --- workflows: open, switch, suggest ---------------------------------------------

	let pending: WorkflowSelection | undefined;
	let acceptingSuggestion = false;
	let opened: WorkflowSelection | undefined;
	let continuing: WorkflowSelection | undefined;

	/** The workflow the next start opens: a clicked one, or the route's. */
	function opening(): WorkflowSelection {
		const next = pending ??
			selection ?? { datasetId, taskId: tasks[0]?.taskId ?? '', kind, variant: 'objects' };
		pending = undefined;
		opened = next;
		return next;
	}

	function adjacent(step: 1 | -1): WorkflowSelection {
		const index = tasks.findIndex((entry) => entry.taskId === selection?.taskId);
		const next = continuing
			? continuing
			: tasks.length
				? {
						datasetId,
						taskId: tasks[(index + step + tasks.length) % tasks.length]!.taskId,
						kind,
						variant: pass
					}
				: (selection ?? { datasetId, taskId: '', kind, variant: pass });
		continuing = undefined;
		opened = next;
		return next;
	}

	function navigate() {
		const next = opened;
		opened = undefined;
		if (!next || sameSelection(next, selection)) return;
		const path = destinationPath(next.datasetId, kind === 'review' ? 'review' : 'annotate');
		// The path is resolved; only the workflow query is appended.
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		void goto(`${path}${workflowQuery(next)}`);
	}

	offerAction('startWork', {
		run: () => {
			work.start(opening(), acceptingSuggestion);
			navigate();
		},
		// A workflow link may be pressed before it sets `pending`, so listed
		// workflows keep Start available for the press that opens one.
		enabled: () => !!(pending ?? selection) || tasks.length > 0
	});
	offerAction('nextWorkflow', {
		run: () => {
			work.start(adjacent(1));
			navigate();
		},
		enabled: () => tasks.length > 1 || !!continuing
	});
	offerAction('previousWorkflow', {
		run: () => {
			work.start(adjacent(-1));
			navigate();
		},
		enabled: () => tasks.length > 1
	});

	function openWorkflow(next: WorkflowSelection) {
		workflowOpen = false;
		pending = next;
		if (!actions.activate('startWork')) pending = undefined;
	}

	let choices = $state.raw<QueueChoices | undefined>();
	let choicesAt = $state.raw<{ at: WorkflowSelection; boundary: number; empty: boolean }>();
	// A pending read for the next boundary must never auto-open an older suggestion.
	const answered = $derived(
		started &&
			choicesAt?.boundary === work.boundaries &&
			choicesAt.empty === (view.kind === 'empty') &&
			sameSelection(choicesAt.at, selection)
	);
	const exhausted = $derived(answered && !!choices?.exhausted);
	const siblingOpen = $derived(
		exhausted &&
			choices?.workflows.some((row) => row.taskId === selection?.taskId && row.leadingPass !== pass)
	);
	/**
	 * Stay here dismisses the suggestion at one boundary of one workflow. The
	 * server starts a new dwell and may suggest the same workflow after it (A1).
	 */
	let dismissed = $state.raw<{ at: WorkflowSelection; boundary: number } | undefined>();
	let choicesFor = 0;

	async function refreshChoices(at: WorkflowSelection | undefined, stayHere = false) {
		if (!at) return;
		const request = ++choicesFor;
		const boundary = work.boundaries;
		const empty = view.kind === 'empty';
		const result = await work.queueChoices(
			at,
			stayHere ? { suggestionId: choices?.suggestionId } : undefined
		);
		if (request !== choicesFor || !sameSelection(at, selection)) return;
		if (!result?.ok) {
			choicesAt = undefined;
			return;
		}
		choices = result.value;
		choicesAt = { at, boundary, empty };
	}

	// Ask at every item boundary and whenever the queue runs out (A1).
	$effect(() => {
		void work.boundaries;
		const at = selection;
		const active = started;
		const empty = view.kind === 'empty';
		untrack(() => {
			if (active || empty) void refreshChoices(at);
			else {
				choicesFor++;
				choices = undefined;
				choicesAt = undefined;
				dismissed = undefined;
			}
		});
	});

	const suggestion = $derived.by(() => {
		if (!answered || !selection || !choices?.suggestedTaskId || !choices.suggestedPass)
			return undefined;
		if (view.kind !== 'empty' && (!claimed?.displayed || exhausted)) return undefined;
		const { suggestedTaskId, suggestedPass } = choices;
		if (suggestedTaskId === selection.taskId && suggestedPass === pass) return undefined;
		if (dismissed?.boundary === work.boundaries && sameSelection(dismissed.at, selection))
			return undefined;
		return choices.workflows.find(
			(entry) => entry.taskId === suggestedTaskId && entry.leadingPass === suggestedPass
		);
	});

	// Keep the last rendered message through acquisition and ranking within this
	// workflow. Only the current suggestion can drive an action or continuation.
	const currentNotice = $derived(
		suggestion && selection
			? { at: selection, opportunity: suggestion, reason: choices?.suggestionReason }
			: undefined
	);
	let lastNotice = $state.raw<typeof currentNotice>();
	const retaining = $derived(
		started &&
			choicesAt &&
			!choicesAt.empty &&
			sameSelection(lastNotice?.at, selection) &&
			(view.kind === 'acquiring' || (claimed && (!claimed.displayed || !answered)))
	);
	const notice = $derived(currentNotice ?? (retaining ? lastNotice : undefined));
	$effect(() => {
		if (currentNotice && claimed) lastNotice = currentNotice;
		else if (!retaining) lastNotice = undefined;
	});

	// A choice can arrive after editing has begun. Only an empty queue can
	// spare a row above the decision bar. Otherwise use the existing panel.
	const prompt = $derived(
		view.kind !== 'empty' && (wide.current ? workflowCollapsed : !workflowOpen)
			? notice?.opportunity
			: undefined
	);

	function switchTo() {
		const next = suggestion;
		if (!next) return;
		acceptingSuggestion = true;
		openWorkflow({
			datasetId,
			taskId: next.taskId,
			kind,
			variant: next.leadingPass
		});
		acceptingSuggestion = false;
	}

	function stayHere() {
		if (!suggestion || !selection) return;
		workflowOpen = false;
		dismissed = { at: selection, boundary: work.boundaries };
		void refreshChoices(selection, true);
	}

	// Continue with other workflows (Settings): an exhausted queue opens the
	// suggested workflow without a press.
	$effect(() => {
		const next = suggestion;
		const allowed = !!choices?.continueWithOtherWorkflows;
		if (!next || view.kind !== 'empty' || !exhausted || !allowed) return;
		untrack(() => {
			continuing = {
				datasetId,
				taskId: next.taskId,
				kind,
				variant: next.leadingPass
			};
			feedback?.toast(workspace.exhausted.switching(next.name, next.leadingPass));
			actions.activate('nextWorkflow');
		});
	});

	// "Restored unsaved changes" with Discard, as an undoable toast (8 s).
	let announcedRestore = 0;
	$effect(() => {
		const restored = draft?.restored ?? 0;
		if (restored <= announcedRestore) return;
		announcedRestore = restored;
		untrack(() => {
			const restoredTarget = target;
			feedback?.toast(copy.restored, {
				action: { label: copy.discard, run: () => work.discardRestored(restoredTarget) }
			});
		});
	});

	// --- copy ------------------------------------------------------------------------

	const unavailable = $derived(
		selectedPending
			? 'Draw or delete the selected companion box before continuing.'
			: nextBox && !savedBoxes
				? 'Saving the box before opening the next guide.'
				: claimed?.displayed && unfinished
					? unfinished
					: claimed && reviewBlocked
						? workspace.review.blocked[reviewBlocked]
						: claimed && kind === 'review' && reviewChanged && commentTooLong
							? workspace.review.comment.tooLong(commentLimit)
							: (claimed?.displayed && !seen && !undrawable) || held
								? workspace.unavailable.opening
								: claimed || !selection
									? undefined
									: readOnly
										? workspace.unavailable.readOnly
										: started
											? workspace.unavailable.waiting
											: workspace.unavailable.notStarted
	);
	/**
	 * Opening stays in the decision's accessible description. On narrow screens the
	 * line would wrap the decision bar and shrink the canvas for a frame.
	 */
	const nextOpening = $derived(!!surface && unavailable === workspace.unavailable.opening);
	const decisionHint = $derived(
		primary === 'saveDiscovery' &&
			canConclude &&
			pendingDiscovery?.kind === 'add' &&
			pendingDiscovery.geometry.kind === 'pose' &&
			pendingDiscovery.geometry.slots.length > 1
			? poseCopy.saveBeforeNext
			: undefined
	);
	const moved = $derived(!!draft && isPrediction && !sameContent(draft.local, draft.original));
	const canCreate = $derived(
		correctable &&
			(inspected instanceof BoxEditor || inspected instanceof PoseEditor) &&
			inspected.canCreate
	);
</script>

{#snippet workflowSuggestion(inPanel: boolean)}
	{#if notice}
		<SwitchSuggestion
			{inPanel}
			opportunity={notice.opportunity}
			refreshing={!suggestion}
			kindId={taskById(schema, notice.opportunity.taskId)?.kindId}
			reason={notice.reason}
			onswitch={switchTo}
			onstay={stayHere}
		/>
	{/if}
{/snippet}

{#snippet workflowList()}
	{#if view.kind !== 'empty'}
		{@render workflowSuggestion(true)}
	{/if}
	{#if schema}
		<WorkflowPanel
			{schema}
			{tasks}
			{kind}
			{datasetId}
			{selection}
			{choices}
			availability={data.availability?.data}
			availabilityFailed={!!data.availability?.isError}
			checking={!!data.availability?.isFetching}
			oncheck={data.availability ? () => void data.availability?.refetch() : undefined}
			{focus}
			{palette}
			onopen={openWorkflow}
		/>
	{:else if data.schema.isError}
		<p class="px-4 py-3 text-sm text-lb-muted" role="alert">{workspace.schemaUnavailable}</p>
	{/if}
{/snippet}

{#snippet inspector()}
	{#if shown && module && !held}
		<WorkInspector
			{module}
			editor={inspected}
			image={source.original}
			{palette}
			source={seen && !guide ? shown.source : undefined}
			confidence={seen ? predictionConfidence(shown) : undefined}
			companion={linked.find(({ box }) => box.annotationId === selectedBox)?.guide}
			{moved}
			classIds={task?.classIds ?? editorProjection?.classIds ?? []}
			bind:newClass
			{canCreate}
		>
			{#snippet notices()}
				{#if showAddPose}
					<div class="px-4">
						<ActionButton id="addMissingObject" />
					</div>
				{/if}
				{#if comparing}
					<p class="px-4 text-sm text-lb-muted">{workspace.review.comparingReadOnly}</p>
				{/if}
				{#if kind === 'review' && seen}
					<ReviewSubmitter
						{datasetId}
						imageId={shown.imageId}
						taskId={shown.taskId}
						assignmentId={shown.assignmentId}
						revision={shown.revision}
					/>
				{/if}
				{#if kindReadOnly}
					<p class="px-4 text-sm text-lb-muted" role="note">
						{editing?.status === 'readOnly' ? editing.message : workspace.readOnlyKind}
					</p>
				{/if}
				{#if heard.length}
					<div class="px-4" data-testid="review-feedback">
						<ReasonList
							heading={workspace.feedback.heading}
							reasons={heard.map((reason) => ({ ...reason, text: reason.text ?? '' }))}
						/>
					</div>
				{:else if kind === 'annotation' && data.reasons?.isError}
					<p class="flex items-center gap-2 px-4 text-sm text-lb-muted" role="note">
						{workspace.feedback.failed}
						<Button variant="quiet" onclick={() => void data.reasons?.refetch()}>
							{copy.retry}
						</Button>
					</p>
				{/if}
				{#if pass === 'objects' && seen && selectedPending && canDecide}
					<div class="px-4">
						<OfferedActionButton
							id="deleteCompanionBox"
							label="Delete box and continue"
							run={() =>
								selectedPending &&
								work.decide(seen, {
									kind: 'deleteCompanionBox',
									annotationId: selectedPending.annotationId,
									expectedVersion: selectedPending.version
								})}
						/>
					</div>
				{/if}
				{#if guide}
					<GuidePanel
						{guide}
						recorded={!review}
						workflow={taskById(schema, task?.guideTaskId ?? undefined)?.name ??
							task?.guideTaskId ??
							''}
					/>
				{/if}
			{/snippet}
			{#snippet details()}
				{#if imageConversion && seen}{#key JSON.stringify( [seen.selection, seen.assignmentId, shown.generation, shown.revision, seen.baseline] )}<ImageConversion
							image={imageConversion}
							selectable={canPick}
							selected={overviewGuide?.outputId}
							onselect={pickGuide}
							commands={{
								work,
								seen,
								revisit:
									!!cleanOverview && !!editorProjection?.capabilities.includes('revisitGuide'),
								reconcile:
									!!cleanOverview && !!editorProjection?.capabilities.includes('reconcileCompanion')
							}}
						/>{/key}{/if}
				{#if dispositions.length}
					<div class="px-4">
						<DispositionList
							{dispositions}
							{guideNumbers}
							{proposals}
							editable={correctable}
							onexclude={askToExclude}
							onkeep={(entry: OriginalDisposition) => proposeDisposition(entry, undefined)}
						/>
					</div>
				{/if}
				{#if review}
					<ReviewPanel
						{review}
						scene={reviewScene}
						comment={reviewComment}
						correcting={reviewChanged}
						editable={correctable}
						oncomment={setComment}
						onshow={showChange}
					/>
				{/if}
			{/snippet}
			{#snippet footer()}
				<div class="flex flex-wrap gap-2 border-t border-lb-rule px-4 pt-4">
					<ActionButton id="reset" />
					{#if editorProjection?.suppressed.length}
						<ActionButton
							id="showSuppressed"
							variant="quiet"
							aria-pressed={showSuppressed}
							label={workspace.showSuppressed}
						/>
					{/if}
				</div>
			{/snippet}
		</WorkInspector>
	{/if}
{/snippet}

<div
	use:fillViewport
	class="flex min-h-0 flex-col"
	data-testid="work-workspace"
	data-view={view.kind}
	data-kind={kind}
>
	{#if data.progress.data}
		<ProgressTouchline {datasetId} progress={data.progress.data} failed={data.progress.isError} />
	{/if}
	<div class="flex min-h-0 flex-1">
		{#if wide.current && !workflowCollapsed && selection}
			<aside
				aria-label={workspace.workflowPanel}
				class="flex w-70 shrink-0 flex-col overflow-y-auto border-r border-lb-rule bg-lb-surface"
			>
				<h2 class="px-4 pt-4 pb-1 text-lg font-semibold">{workspace.workflowPanel}</h2>
				{@render workflowList()}
			</aside>
		{/if}

		<div class="flex min-w-0 flex-1 flex-col">
			<!-- Equal side tracks keep the heading on the image axis even when the tool counts differ. -->
			<div
				class="work-image-bar flex min-h-14 shrink-0 flex-wrap items-center justify-between border-b border-lb-rule bg-lb-surface px-1 py-1 sm:grid sm:grid-cols-[11rem_minmax(0,1fr)_11rem] sm:px-2 sm:py-0 [&_button]:relative [&_button]:z-10"
				class:withNotices={work.cleanupPending ||
					!!readOnly ||
					work.stranded.some((entry) => sameSelection(selection, entry.selection))}
				data-testid="image-bar"
			>
				{#if selection}
					<div class="flex items-center">
						<div
							class="flex"
							role={prompt ? 'region' : undefined}
							aria-label={prompt ? workspace.switchSuggestion.region : undefined}
							data-testid={prompt ? 'switch-suggestion' : undefined}
						>
							<ActionButton
								id="toggleWorkflowPanel"
								variant="quiet"
								iconOnly
								bind:ref={workflowToggle}
								aria-expanded={wide.current ? !workflowCollapsed : workflowOpen}
								label={prompt ? workspace.switchSuggestion.open : undefined}
								class={prompt
									? 'flex-col gap-0.5 bg-lb-raised text-lb-signal ring-1 ring-lb-signal ring-inset'
									: undefined}
							>
								{#snippet icon()}
									<PanelLeft aria-hidden="true" />
									{#if prompt}
										<span class="text-[min(0.6875rem,11px)] leading-none tracking-tight">
											{workspace.switchSuggestion.prompt}
										</span>
									{/if}
								{/snippet}
							</ActionButton>
							{#if prompt}
								<span role="status" class="sr-only">
									{workspace.switchSuggestion.switchTo(prompt.name, prompt.leadingPass)}
									{workspace.switchSuggestion.reasons[notice?.reason ?? 'available']}
								</span>
							{/if}
						</div>
						<ActionButton id="openTutorial" variant="quiet" iconOnly>
							{#snippet icon()}<BookOpen aria-hidden="true" />{/snippet}
						</ActionButton>
						{#if visible || held}
							<ActionButton id="loadOriginalDetail" variant="quiet" iconOnly>
								{#snippet icon()}<ScanSearch aria-hidden="true" />{/snippet}
							</ActionButton>
						{/if}
					</div>
				{/if}
				<div
					class="work-heading order-first min-w-0 basis-full px-2 text-center sm:order-none sm:col-start-2"
				>
					<h1 class="text-lg leading-tight font-semibold text-lb-ink">
						{selection ? workspace.title(pass) : workspace.destination[kind]}
					</h1>
					{#if selection}
						{@const context = workspace.contextLine(
							kindId ? workspace.kindName(kindId) : task ? workspace.kindName(task.kindId) : '',
							task?.name ?? selection.taskId
						)}
						<p class="truncate text-sm text-lb-muted" title={context}>{context}</p>
						{#if review?.selfReviewException && (wide.current ? inspectorCollapsed : !inspectorOpen)}
							<p class="text-sm font-semibold text-lb-ink" role="note">
								{workspace.review.selfReview.title}
							</p>
						{/if}
					{/if}
				</div>
				{#if visible || held}
					<div role="toolbar" aria-label={workspace.viewTools} class="ml-auto flex items-center">
						<ActionButton id="togglePan" variant="quiet" iconOnly aria-pressed={controller.panMode}>
							{#snippet icon()}<Hand aria-hidden="true" />{/snippet}
						</ActionButton>
						<ActionButton id="fit" variant="quiet" iconOnly>
							{#snippet icon()}<Fullscreen aria-hidden="true" />{/snippet}
						</ActionButton>
						<ActionButton id="refocus" variant="quiet" iconOnly>
							{#snippet icon()}<LocateFixed aria-hidden="true" />{/snippet}
						</ActionButton>
						<ActionButton
							id="toggleInspectorPanel"
							variant="quiet"
							iconOnly
							bind:ref={inspectorToggle}
							aria-expanded={wide.current ? !inspectorCollapsed : inspectorOpen}
						>
							{#snippet icon()}<PanelRight aria-hidden="true" />{/snippet}
						</ActionButton>
					</div>
				{/if}
			</div>

			<!-- Canvas well -->
			<div class="flex min-h-0 flex-1 flex-col bg-lb-ground">
				{#if !shown && !surface}
					<div
						class="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto px-4 py-6 sm:px-10 sm:py-12"
					>
						<StrandedChanges {work} {selection} {seen} fallbackFocus={() => workflowToggle} />
						{#if !selection}
							<WorkflowChooser {kind}>
								{@render workflowList()}
								{#if schema && !tasks.length}
									<div class="p-4">
										<OutcomeNotice
											state="pending"
											title={workspace.noWorkflows.title}
											body={workspace.noWorkflows.body}
										>
											{#snippet actions()}
												<Button href={resolve('/datasets')}>{start.choose}</Button>
											{/snippet}
										</OutcomeNotice>
									</div>
								{/if}
							</WorkflowChooser>
						{:else if !started}
							<OutcomeNotice
								state="pending"
								title={copy.notStarted.title}
								body={copy.notStarted.body}
							>
								{#snippet actions()}
									<ActionButton
										id="startWork"
										variant="primary"
										label={kind === 'review' ? workspace.startReview : undefined}
									/>
								{/snippet}
							</OutcomeNotice>
						{:else if view.kind === 'idle' || view.kind === 'acquiring'}
							<p role="status" class="text-lb-muted">{copy.acquiring}</p>
						{:else if view.kind === 'empty'}
							{@const nothing = kind === 'review' ? workspace.review.empty : copy.empty}
							<OutcomeNotice
								state="complete"
								title={exhausted && !siblingOpen
									? workspace.exhausted.title
									: kind === 'annotation' && pass === 'overview'
										? workspace.exhausted.overview
										: nothing.title}
								body={exhausted ? workspace.exhausted.body : nothing.body}
							>
								{#snippet actions()}
									<OfferedActionButton id="checkForWork" run={() => work.checkAgain(selection)} />
								{/snippet}
							</OutcomeNotice>
						{:else if view.kind === 'previousFailed'}
							<OutcomeNotice state="warning" title="Previous review" body={view.message}>
								{#snippet actions()}
									{#if view.retry}<ActionButton id="previous" label="Retry Previous" />
									{:else}<OfferedActionButton
											id="checkForWork"
											run={() => work.checkAgain(selection)}
										/>{/if}
								{/snippet}
							</OutcomeNotice>
						{:else if view.kind === 'blocked'}
							{@const notice = copy.blocked[view.reason]}
							<OutcomeNotice state="warning" title={notice.title} body={notice.body}>
								{#snippet actions()}
									<OfferedActionButton id="checkForWork" run={() => work.checkAgain(selection)} />
								{/snippet}
							</OutcomeNotice>
						{:else if view.kind === 'retryLater'}
							<OutcomeNotice
								state="progress"
								title={copy.retryLater.title}
								body={copy.retryLater.body}
							>
								{#snippet actions()}
									<OfferedActionButton
										id="checkForWork"
										label={copy.checkNow}
										run={() => work.checkAgain(selection)}
									/>
								{/snippet}
							</OutcomeNotice>
						{:else if view.kind === 'failed'}
							{@const notice = failureNotice(view.failure)}
							<OutcomeNotice
								state="danger"
								urgent
								title={notice.title}
								body={notice.body}
								reference={notice.reference}
							>
								{#snippet actions()}
									<OfferedActionButton
										id="checkForWork"
										label={copy.retry}
										run={() => work.checkAgain(selection)}
									/>
								{/snippet}
							</OutcomeNotice>
						{/if}
					</div>
				{:else}
					<section
						aria-label={canvasCopy.label}
						class="relative flex min-h-0 flex-1 flex-col"
						data-testid="work-item"
						data-image={(surface?.item ?? shown)?.imageId}
						aria-busy={held ? 'true' : undefined}
					>
						<!-- Recovery and takeover share one scroll area. The image and decisions
						     remain usable without copying or discarding an earlier draft. -->
						<div class="work-notices" use:keepNoticeFocusVisible>
							<StrandedChanges {work} {selection} {seen} fallbackFocus={() => workflowToggle} />
							{#if readOnly}
								<div class="border-b border-lb-rule bg-lb-surface px-4 py-3">
									<OutcomeNotice
										state="pending"
										title={copy.takeover.title}
										body={readOnly.takeover.kind === 'lost'
											? copy.takeover.lost
											: copy.takeover.body}
									>
										{#snippet actions()}
											<OfferedActionButton
												id="takeOver"
												variant="primary"
												busy={readOnly.takeover.kind === 'sending'}
												run={() => target && work.takeOver(target)}
											/>
											<OfferedActionButton
												id="checkForWork"
												run={() => work.checkAgain(selection)}
											/>
										{/snippet}
									</OutcomeNotice>
								</div>
							{:else if !surface && claimed && !claimed.displayed}
								<p role="status" class="px-4 py-3 text-lb-muted">{copy.opening}</p>
							{/if}
						</div>
						{#if surface}
							<!-- Comparing covers the editor, which keeps its undo history but takes no input. -->
							<div class="relative flex min-h-0 flex-1 flex-col">
								<div class="flex min-h-0 flex-1 flex-col" inert={!!surface.comparison}>
									<WorkCanvas
										bind:this={canvas}
										{datasetId}
										item={surface.item}
										overviewGuide={held ? undefined : overviewGuide}
										{kind}
										local={surface.local}
										editable={!held && editable}
										retained={!!held}
										module={surface.module}
										adapter={surface.adapter}
										{source}
										{controller}
										{palette}
										{labels}
										classId={newClass}
										{showSuppressed}
										{className}
										bind:editor
										bind:displayed
										onedit={editCanvas}
									>
										{#snippet status({ phase })}
											<div class="absolute inset-0 grid place-items-center p-6 text-center">
												{#if phase === 'failed'}
													<div class="flex flex-col items-center gap-3" role="alert">
														<p class="font-semibold text-lb-ink">{canvasCopy.unavailable}</p>
														<p class="text-sm text-lb-muted">{canvasCopy.unavailableBody}</p>
														<Button class="pointer-events-auto" onclick={() => source.retry()}>
															{canvasCopy.retry}
														</Button>
													</div>
												{:else if !source.picture}
													<p class="text-lb-muted" role="status">{canvasCopy.loading}</p>
												{/if}
											</div>
										{/snippet}
									</WorkCanvas>
								</div>
								{#if surface.comparison}
									<div class="absolute inset-0 flex flex-col bg-lb-ground" data-testid="comparison">
										<ComparisonCanvas
											scene={surface.comparison.scene}
											mode={surface.comparison.mode}
											{controller}
											{palette}
											focusId={surface.comparison.focusId}
											picture={source.picture}
											phase={source.phase}
											class="min-h-0 flex-1"
										/>
										<p class="sr-only" role="status">{workspace.review.comparingReadOnly}</p>
									</div>
								{/if}
							</div>
						{/if}
					</section>
				{/if}
			</div>
		</div>

		{#if wide.current && !inspectorCollapsed && (shown || held)}
			<aside
				aria-label={workspace.inspector}
				class="flex w-80 shrink-0 flex-col overflow-y-auto border-l border-lb-rule bg-lb-surface"
			>
				<h2 class="px-4 pt-4 text-lg font-semibold">{workspace.inspector}</h2>
				{@render inspector()}
			</aside>
		{/if}
	</div>

	{#if view.kind === 'empty'}
		{@render workflowSuggestion(false)}
	{/if}

	<!-- Decision bar: one primary decision, always bottom right -->
	<div
		class="work-decisions flex min-h-16 shrink-0 flex-wrap items-center gap-1 border-t border-lb-rule bg-lb-surface px-2 py-1 sm:gap-x-2 sm:px-4 sm:py-2"
	>
		{#if selection}
			<div role="toolbar" aria-label={workspace.decisions} class="flex items-center gap-1 sm:gap-2">
				<ActionButton id="previous" iconOnly={!wide.current}>
					{#snippet icon()}<ChevronLeft aria-hidden="true" />{/snippet}
				</ActionButton>
				<ActionButton
					id="skip"
					iconOnly={!wide.current}
					label={converting ? guideCopy.skipLabel : undefined}
				>
					{#snippet icon()}<SkipForward aria-hidden="true" />{/snippet}
				</ActionButton>
				{#if converting}
					<ActionButton id="excludeObject" iconOnly={!wide.current}>
						{#snippet icon()}<Ban aria-hidden="true" />{/snippet}
					</ActionButton>
				{/if}
			</div>
			{#if visible || held}
				<div
					role="toolbar"
					aria-label={workspace.editTools}
					class="contents sm:flex sm:flex-wrap sm:items-center sm:gap-1"
				>
					<ActionButton id="undo" variant="quiet" iconOnly>
						{#snippet icon()}<Undo2 aria-hidden="true" />{/snippet}
					</ActionButton>
					<ActionButton id="redo" variant="quiet" iconOnly>
						{#snippet icon()}<Redo2 aria-hidden="true" />{/snippet}
					</ActionButton>
					{#if poseEditor?.activeSlot !== undefined}
						<ActionButton id="deleteObject" label={poseCopy.clearPoint} variant="quiet" iconOnly>
							{#snippet icon()}<Eraser aria-hidden="true" />{/snippet}
						</ActionButton>
					{:else if pass !== 'objects' || kind === 'review'}
						<ActionButton id="deleteObject" variant="quiet" iconOnly>
							{#snippet icon()}<Trash2 aria-hidden="true" />{/snippet}
						</ActionButton>
					{/if}
					{#if poseEditor}
						<ActionButton
							id="toggleOccluded"
							variant="quiet"
							iconOnly
							aria-pressed={!!editingPose?.occluded}
							class="aria-pressed:bg-lb-raised aria-pressed:text-lb-signal aria-pressed:ring-2 aria-pressed:ring-lb-signal aria-pressed:ring-inset"
						>
							{#snippet icon()}<EyeOff aria-hidden="true" />{/snippet}
						</ActionButton>
						<ActionButton id="markNotPresent" variant="quiet" iconOnly>
							{#snippet icon()}<MapPinOff aria-hidden="true" />{/snippet}
						</ActionButton>
					{/if}
					{#if isPrediction}
						<ActionButton id="acceptSuggestion" variant="quiet" iconOnly>
							{#snippet icon()}<Check aria-hidden="true" />{/snippet}
						</ActionButton>
						<ActionButton id="discardSuggestion" variant="quiet" iconOnly>
							{#snippet icon()}<X aria-hidden="true" />{/snippet}
						</ActionButton>
					{/if}
					{#if review && seen}
						{#if wide.current}
							<ComparisonToggle state={comparison} />
						{:else}
							<ActionButton
								id="toggleOriginal"
								variant="quiet"
								iconOnly
								aria-pressed={comparison.mode === 'original'}
							>
								{#snippet icon()}<Eye aria-hidden="true" />{/snippet}
							</ActionButton>
						{/if}
					{/if}
				</div>
			{/if}
		{/if}
		<div class="work-decision contents">
			<div
				class="work-feedback order-first flex min-w-0 basis-full flex-wrap items-center gap-x-2 lg:order-none lg:flex-auto lg:basis-48"
			>
				<WorkFeedback
					{work}
					{selection}
					{draft}
					{target}
					{confirmation}
					unavailable={unavailable ?? decisionHint}
					quiet={nextOpening}
					unavailableId="decision-unavailable"
				/>
				{#if queuing && local?.kind === 'overview'}
					<span class="text-sm text-lb-muted" role="status">
						{copy.discovery.saving(local.changes.length)}
					</span>
				{/if}
				<SaveStatus {draft} />
			</div>
			<!-- Announce only for the workflow this route shows and the coordinator holds. -->
			<p class="sr-only" role="status" data-testid="work-status">{started ? work.status : ''}</p>
			<ActionButton
				id={primary}
				variant="primary"
				size="decision"
				class="ml-auto min-w-0 px-3 sm:min-w-40 sm:px-5"
				showShortcut={!compact.current}
				busy={sending}
				describedBy={unavailable || decisionHint
					? 'decision-unavailable'
					: primary === 'submitCorrection'
						? 'decision-correction'
						: undefined}
			/>
			{#if primary === 'submitCorrection'}
				<span class="sr-only" id="decision-correction">
					{pass === 'objects' ? workspace.review.submitObjects : workspace.review.submitOverview}
				</span>
			{/if}
		</div>
	</div>
</div>

{#if task}
	<TutorialDialog bind:open={tutorialOpen} {datasetId} {task} />
{/if}

<ExcludeDialog
	bind:open={excluding}
	bind:choice={exclusionChoice}
	bind:problem={exclusionProblem}
	body={kind === 'review' ? guideCopy.exclude.correctionBody : guideCopy.exclude.body}
	initial={exclusion}
/>

{#if !wide.current}
	<Drawer
		bind:open={workflowOpen}
		side="left"
		title={workspace.workflowPanel}
		toggleAction="toggleWorkflowPanel"
		returnFocus={() => workflowToggle}
	>
		{@render workflowList()}
	</Drawer>
	<Drawer
		bind:open={inspectorOpen}
		side="right"
		title={workspace.inspector}
		toggleAction="toggleInspectorPanel"
		returnFocus={() => inspectorToggle}
	>
		{@render inspector()}
	</Drawer>
{/if}

<style>
	.work-notices {
		flex: none;
		max-height: 50%;
		overflow-y: auto;
		scroll-padding: 4px;
		scrollbar-width: thin;
	}

	/* Warnings can stack across failures. Limit them independently of the tools. */
	.work-feedback {
		max-height: max(56px, 100dvh - 24rem);
		overflow-y: auto;
		scrollbar-width: thin;
		scroll-padding: 4px;
		padding-inline: 4px;
	}

	.work-feedback :global(button) {
		max-width: 100%;
		min-height: 44px;
		white-space: normal;
		outline-offset: -2px;
	}

	/* A larger browser font must not add another row of icon-only tools. */
	@media (width < 600px) {
		/* Even a wrapped heading leaves room for at least one full touch target. */
		.work-image-bar {
			min-height: 0;
			max-height: calc(100% - 48px);
			overflow-y: auto;
			scrollbar-width: thin;
		}

		/* Keep one touch target each for recovery and the canvas. */
		.work-image-bar.withNotices {
			max-height: max(48px, 100% - 112px);
		}

		.work-image-bar :global(button),
		.work-decisions [role='toolbar'] :global(button) {
			width: 44px;
			height: 44px;
		}
	}

	@media (height < 480px) {
		.work-decision {
			display: flex;
			flex: 1 1 240px;
			align-items: center;
			min-width: 0;
			gap: 4px;
		}

		.work-feedback {
			flex: 1;
			max-height: max(52px, 100dvh - 16rem);
		}

		.work-feedback :global([data-save-state]) {
			white-space: normal;
		}
	}

	@media (height < 480px) and (width < 600px) {
		.work-image-bar {
			padding: 0 4px;
		}

		.work-heading h1,
		.work-heading p {
			line-height: 1.125;
		}

		.work-decisions {
			min-height: 0;
			padding: 4px;
			column-gap: 0;
			row-gap: 4px;
		}

		.work-decisions [role='toolbar'] {
			column-gap: 2px;
		}

		.work-decision > :global(button) {
			height: auto;
			min-height: 48px;
			max-width: calc(100% - 64px);
			white-space: normal;
			line-height: 1.125;
			padding-inline: 8px;
		}
	}

	@media (height < 480px) and (width < 16rem) {
		.work-heading {
			display: grid;
			grid-template-columns: auto minmax(0, 1fr);
			align-items: baseline;
			column-gap: 4px;
			padding-inline: 0;
		}

		.work-heading [role='note'] {
			grid-column: 1 / -1;
		}
	}
</style>
