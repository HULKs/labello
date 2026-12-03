<script lang="ts">
	import { onDestroy, untrack, type Snippet } from 'svelte';
	import type { WorkKind, WorkspaceItem } from '#lib/api/contract.js';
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
	let current = $state.raw<EditingTool | undefined>();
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
		if (!scene || !input) return;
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
		input = undefined;
		loadedFor = undefined;
		guideEditor.load({ objects: [] });
	}
	onDestroy(clear);

	// Build or reload the editor whenever the item, its editability or a
	// draft decision changes what the user should see.
	$effect(() => {
		// The previous image stays on screen while this one loads: nothing is drawn on it.
		const original = source.shows({ datasetId, imageId: item.imageId })
			? source.original
			: undefined;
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
		const key = `${item.assignmentId}/${item.imageId}/${editable}/${showSuppressed}/${overviewGuide?.outputId ?? ''}`;
		untrack(() => {
			if (!next) {
				clear();
				return;
			}
			const baseline = baselineOf(next.item);
			const report = () => {
				displayed = {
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
			const fresh = !loadedFor?.startsWith(`${item.assignmentId}/${item.imageId}/`);
			const built = adapter.build(next);
			input = next;
			scene = built;
			shown = next.local;
			contents.set(built.draft as object, next.local);
			if (!current || loadedModule !== module) {
				current = module.create({
					draft: built.draft,
					classId,
					canCreate: built.canCreate,
					readOnly: !editable,
					className,
					onChange: (change) => commit(change.draft)
				});
				loadedModule = module;
			} else {
				current.readOnly = !editable;
				const tool = current as EditingTool & {
					load(draft: unknown, options?: { keepSelection?: boolean }): void;
					canCreate: boolean;
				};
				tool.canCreate = built.canCreate;
				tool.load(built.draft, { keepSelection: !fresh });
			}
			loadedFor = key;
			loadedBaseline = baseline;
			guideEditor.load(built.guides ?? { objects: [] });
			const focus = built.focusId;
			if (focus && (fresh || overviewGuide))
				(current as { select?(id: string): void }).select?.(focus);
			editor = current;
			report();
		});
	});

	// New objects take the class chosen in the inspector.
	$effect(() => {
		const tool = current as { classId?: string } | undefined;
		if (tool && classId !== undefined) tool.classId = classId;
	});

	const Overlay = $derived(module.Overlay);
</script>

<Viewport
	{controller}
	picture={source.picture}
	phase={source.phase}
	tool={current}
	interactive={!!current}
	panModifier={actions.panModifier}
	label={canvasCopy.label}
	{status}
	class="min-h-0 flex-1"
>
	{#snippet overlay(frame)}
		{#if guideEditor.draft.objects.length}
			<BoxOverlay editor={guideEditor} {frame} {palette} />
		{/if}
		{#if current}
			<Overlay editor={current} {frame} {palette} />
		{/if}
	{/snippet}
</Viewport>
