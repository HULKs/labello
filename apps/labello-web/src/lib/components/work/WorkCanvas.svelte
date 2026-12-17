<script lang="ts">
	import { onDestroy, untrack, type Snippet } from 'svelte';
	import type { WorkKind, WorkspaceItem } from '#lib/api/contract.js';
	import CompanionPose from './CompanionPose.svelte';
	import { slotFromWire } from '#lib/canvas/tools/pose/codec.js';
	import { poseBounds, unansweredSlot } from '#lib/canvas/tools/pose/model.js';
	import { PoseEditor } from '#lib/canvas/tools/pose/editor.svelte.js';
	import { pendingCompanions } from '#lib/work/display-context.js';
	import { useActions } from '#lib/actions/registry.svelte.js';
	import type { RegisteredEditor } from '#lib/canvas/editors/module.js';
	import type { ImageSource } from '#lib/canvas/image-source.svelte.js';
	import BoxOverlay from '#lib/canvas/tools/box/BoxOverlay.svelte';
	import { BoxEditor } from '#lib/canvas/tools/box/editor.svelte.js';
	import type { SlotLabels } from '#lib/canvas/tools/pose/template.js';
	import type { EditingTool } from '#lib/canvas/types.js';
	import Viewport from '#lib/canvas/Viewport.svelte';
	import type { ViewportController } from '#lib/canvas/viewport.svelte.js';
	import type { RendererPalette } from '#lib/design/palette.js';
	import { canvas as canvasCopy } from '#lib/strings/en.js';
	import { baselineOf, drawsSame, type Displayed, type WorkContent } from '#lib/work/content.js';
	import type { Scene, SceneAdapter, SceneInput } from '#lib/work/scene/index.js';

	/**
	 * The displayed item's editor on the shared viewport (F9). The kind's
	 * module draws and edits; its scene adapter turns the coordinator's
	 * `local` content into the editor's draft and every committed change back
	 * into content for `onedit`. Persisting, saving and confirming stay with
	 * the work coordinator, so this is the only bridge between gestures and
	 * package 29 drafts. The editor reloads only when `local` differs from
	 * what it last produced (a restored, discarded or rebased draft) or the
	 * committed objects changed. Until the item's own image has decoded there
	 * is no editor, and `displayed` says exactly what is on screen.
	 */
	let {
		datasetId,
		item,
		overviewGuide,
		kind,
		local,
		editable,
		module,
		adapter,
		source,
		controller,
		palette,
		labels,
		classId,
		showSuppressed = false,
		retained = false,
		className,
		editor = $bindable(),
		displayed = $bindable(),
		onedit,
		status
	}: {
		datasetId: string;
		item: WorkspaceItem;
		overviewGuide?: SceneInput['overviewGuide'];
		kind: WorkKind;
		local: WorkContent;
		editable: boolean;
		module: RegisteredEditor;
		adapter: SceneAdapter;
		source: ImageSource;
		controller: ViewportController;
		palette: RendererPalette;
		labels: SlotLabels;
		/** Class for new objects. */
		classId: string | undefined;
		showSuppressed?: boolean;
		/** Keep the last scene visible without publishing its editor or decision identity. */
		retained?: boolean;
		className: (classId: string) => string | undefined;
		editor?: EditingTool | undefined;
		/** What is drawn now; undefined while the item's image is not on screen. */
		displayed?: Displayed | undefined;
		onedit: (content: WorkContent) => void;
		status?: Snippet<[{ phase: 'idle' | 'loading' | 'ready' | 'failed' }]>;
	} = $props();

	const actions = useActions();

	const guideEditor = new BoxEditor({ readOnly: true });
	let scene: Scene | undefined;
	let input: SceneInput | undefined;
	/** The content the editor last produced or was loaded from. */
	let shown: WorkContent | undefined;
	let loadedFor: string | undefined;
	let loadedModule: RegisteredEditor | undefined;
	let loadedBaseline: string | undefined;
	let loadedGuide: string | undefined;
	let current = $state.raw<EditingTool | undefined>();
	let prepared = $state.raw<Displayed | undefined>();
	let framedFor = $state<string>();
	const frameKey = $derived(`${datasetId}/${item.assignmentId}/${item.generation}/${item.imageId}`);
	const picture = $derived(
		source.shows({ datasetId, imageId: item.imageId }) ? source.picture : undefined
	);
	const awaitingFocus = $derived(
		!retained && item.variant === 'objects' && picture && framedFor !== frameKey
	);
	const drawing = $derived(
		picture &&
			!awaitingFocus &&
			prepared?.assignmentId === item.assignmentId &&
			prepared.imageId === item.imageId &&
			prepared.original === source.original
			? current
			: undefined
	);
	const tool = $derived(retained ? undefined : drawing);
	/**
	 * The content behind each draft in the editor's history. Undo returns the
	 * exact draft object, so it also returns the exact content: an untouched
	 * prediction never comes back as a moved one through pixel rounding.
	 */
	const contents = new WeakMap<object, WorkContent>();

	/** A review's comment is typed beside the canvas: no canvas edit changes it. */
	function keepComment(content: WorkContent, local: WorkContent): WorkContent {
		return content.kind === 'review' && local.kind === 'review'
			? { ...content, comment: local.comment }
			: content;
	}

	function commit(draft: unknown) {
		if (!scene || !input || !editable || retained) return;
		const known = contents.get(draft as object);
		const content = known ? keepComment(known, input.local) : adapter.content(input, scene, draft);
		if (!content) return;
		contents.set(draft as object, content);
		shown = content;
		input = { ...input, local: content };
		onedit(content);
	}

	/** Return to `original` as one edit of the editor's history, so Undo brings the work back. */
	export function reset(original: WorkContent) {
		if (!input || !current) return;
		const content = keepComment(original, input.local);
		const { draft } = adapter.build({ ...input, local: content });
		contents.set(draft as object, content);
		current.replace(draft);
	}

	function clear() {
		current = undefined;
		editor = undefined;
		displayed = undefined;
		prepared = undefined;
		input = undefined;
		loadedFor = undefined;
		loadedGuide = undefined;
		guideEditor.load({ objects: [] });
	}
	onDestroy(clear);

	// Build or reload the editor whenever the item, its editability or a
	// draft decision changes what the user should see.
	$effect(() => {
		if (retained) {
			// Freeze the rendered scene, including the selected conversion guide.
			// Rebuild on resumption even if the server returns the same assignment.
			untrack(() => {
				if (current) current.readOnly = true;
				editor = undefined;
				loadedFor = undefined;
			});
			return;
		}
		const original = picture && source.original;
		const next: SceneInput | undefined = original && {
			item,
			overviewGuide,
			kind,
			local,
			original,
			editable,
			labels,
			showSuppressed
		};
		const key = `${frameKey}/${editable}/${showSuppressed}/${overviewGuide?.outputId ?? ''}`;
		untrack(() => {
			if (!next) {
				clear();
				return;
			}
			const baseline = baselineOf(next.item);
			const report = () => {
				prepared = {
					datasetId,
					imageId: next.item.imageId,
					assignmentId: next.item.assignmentId,
					baseline,
					original: next.original
				};
			};
			const sameItem = loadedFor === key && loadedModule === module && loadedBaseline === baseline;
			if (sameItem && shown && drawsSame(shown, next.local)) {
				input = next;
				return;
			}
			const fresh = !loadedFor?.startsWith(`${frameKey}/`);
			const guideId = next.item.editor?.guide?.disposition.objectGroupId;
			const changedGuide = loadedGuide !== guideId;
			loadedGuide = guideId;
			const built = adapter.build(next);
			input = next;
			scene = built;
			shown = next.local;
			contents.set(built.draft as object, next.local);
			if (fresh || !current || loadedModule !== module) {
				const nextEditor = module.create({
					draft: built.draft,
					classId,
					canCreate: built.canCreate,
					readOnly: !editable,
					className,
					onChange: (change) => {
						if (current === nextEditor) commit(change.draft);
					}
				});
				current = nextEditor;
				loadedModule = module;
			} else {
				current.readOnly = !editable;
				const tool = current as EditingTool & {
					load(draft: unknown, options?: { keepSelection?: boolean }): void;
					canCreate: boolean;
				};
				tool.canCreate = built.canCreate;
				tool.load(built.draft, { keepSelection: !changedGuide });
			}
			loadedFor = key;
			loadedBaseline = baseline;
			guideEditor.load(built.guides ?? { objects: [] });
			const focus = built.focusId;
			if (focus && (fresh || overviewGuide || changedGuide))
				(current as { select?(id: string): void }).select?.(focus);
			editor = current;
			report();
		});
	});

	// Publish an Objects image, its overlay and decision identity only after
	// the viewport has its initial framing. A new lease on the same image also
	// reframes; edits and original-detail replacement keep manual navigation.
	$effect(() => {
		const next = prepared;
		const tool = current;
		const frame = controller.frame;
		if (
			!next ||
			!tool ||
			!frame ||
			retained ||
			next.assignmentId !== item.assignmentId ||
			next.imageId !== item.imageId ||
			controller.image !== next.original
		) {
			displayed = undefined;
			return;
		}
		if (item.variant === 'objects' && framedFor !== frameKey) {
			untrack(() => controller.focus(focusTarget()));
			framedFor = frameKey;
		}
		displayed = next;
	});

	// New objects take the class chosen in the inspector.
	$effect(() => {
		const tool = current as { classId?: string } | undefined;
		if (tool && classId !== undefined) tool.classId = classId;
	});

	$effect(() => {
		const tool = current;
		if (!(tool instanceof PoseEditor)) return;
		const projection = item.editor;
		if (
			kind !== 'annotation' ||
			item.variant !== 'overview' ||
			!projection?.conversion ||
			projection.guide
		) {
			tool.pendingDiscoveryIds = [];
			tool.pendingObject = undefined;
			return;
		}
		const changes = local.kind === 'overview' ? local.changes : [];
		tool.pendingDiscoveryIds = changes.map((change) => change.annotationId);
		const first = changes[0];
		tool.pendingObject = first?.annotationId;
		// Restore a pending discovery on load, but let Add missing object clear
		// its selection while the same one-point draft remains on screen.
		if (first && first.kind !== 'remove') {
			untrack(() => {
				if (!tool.selectedId) tool.select(first.annotationId);
			});
		}
		tool.canCreate =
			editable &&
			projection.capabilities.includes('createDiscovery') &&
			(!first ||
				(changes.slice(1).every((change) => change.kind === 'add') &&
					first.kind !== 'remove' &&
					first.geometry.kind === 'pose' &&
					first.geometry.slots.length === 1 &&
					projection.template?.keypoints.length === 1));
	});
	// The initial Objects frame is computed before we publish `displayed`.
	const companions = $derived.by(() => {
		const ready = prepared;
		if (
			kind !== 'annotation' ||
			!ready ||
			ready.assignmentId !== item.assignmentId ||
			!picture ||
			ready.baseline !== baselineOf(item)
		)
			return [];
		return pendingCompanions(item, local).map(({ box, guide }) => ({
			box,
			guide,
			slots: guide.keypoints.map(({ slot }) => slotFromWire(slot, ready.original) ?? unansweredSlot)
		}));
	});

	/** Opening a lease, Next guide and Refocus all frame the visible source. */
	export function focusTarget() {
		const tool = current;
		if (tool instanceof PoseEditor && item.variant === 'objects') {
			const guides = guideEditor.draft.objects;
			const sourceBox = guides.find((box) => !box.superseded) ?? guides[0];
			if (sourceBox) return sourceBox.rect;
		}
		if (tool instanceof BoxEditor && prepared) {
			const companion = companions.find(({ box }) => box.annotationId === tool.selectedId);
			const bounds = companion && poseBounds(companion.slots);
			if (bounds) {
				// Leave room to draw around a single point without framing the generated box.
				const width = Math.max(bounds.width, prepared.original.width * 0.08);
				const height = Math.max(bounds.height, prepared.original.height * 0.08);
				return {
					x: bounds.x + (bounds.width - width) / 2,
					y: bounds.y + (bounds.height - height) / 2,
					width,
					height
				};
			}
		}
		return tool?.focusTarget;
	}

	$effect(() => {
		const tool = current;
		if (!(tool instanceof BoxEditor)) return;
		const pending = companions.map(({ box }) => box);
		tool.pendingBoxes = pending.map((box) => box.annotationId);
		if (!tool.selectedId && pending[0]) {
			tool.select(pending[0].annotationId);
			untrack(() => controller.focus(focusTarget()));
		}
		const box = editable && pending.find((box) => box.annotationId === tool.selectedId);
		tool.redrawBox = box ? { id: box.annotationId, version: box.version } : undefined;
	});

	const Overlay = $derived(module.Overlay);
</script>

<Viewport
	{controller}
	{picture}
	phase={source.phase}
	{tool}
	interactive={!!tool}
	panModifier={actions.panModifier}
	label={canvasCopy.label}
	{status}
	class="min-h-0 flex-1"
>
	{#snippet overlay(frame)}
		{#each drawing ? companions : [] as companion (companion.box.annotationId)}
			<CompanionPose
				guide={companion.guide}
				slots={companion.slots}
				{frame}
				color={palette.byId.get(companion.box.classId)?.color ?? palette.strokes.guide.color}
			/>
		{/each}
		{#if drawing && guideEditor.draft.objects.length}
			<BoxOverlay editor={guideEditor} {frame} {palette} />
		{/if}
		{#if drawing}
			<Overlay editor={drawing} {frame} {palette} />
		{/if}
	{/snippet}
</Viewport>
