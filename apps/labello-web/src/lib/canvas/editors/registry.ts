/**
 * The frontend editor registry (F9, decision 05 Task-type registry). The
 * server publishes a kind descriptor per annotation kind (`GET
 * /capabilities`, package 15); the client bundles editors keyed by the same
 * kind ID and payload revision. A kind without a bundled editor, at a
 * revision the editor does not know, or whose draft schema no longer has the
 * fields the editor writes, is listed read-only with a reason.
 *
 * The core knows no kind: a module names its kind and geometry and supplies
 * a factory for its editor, the overlay that draws it, the object list that
 * mirrors it and an optional inspector. Hosts create the editor and render
 * whatever components the module returns. New task types plug in by adding
 * one module to `bundledEditors`.
 */
import type { CapabilityManifest, KindCapability } from '#lib/api/contract.js';
import { editors as copy } from '#lib/strings/en.js';
import { boxEditorModule } from '../tools/box/module.js';
import { poseEditorModule } from '../tools/pose/module.js';
import type { RegisteredEditor } from './module.js';

export * from './module.js';

export type ReadOnlyReason = 'unknownKind' | 'unsupportedRevision' | 'schemaMismatch';

export type KindEditing =
	| { status: 'editable'; capability: KindCapability; editor: RegisteredEditor }
	| { status: 'readOnly'; capability: KindCapability; reason: ReadOnlyReason; message: string };

/** Editors bundled with this build. */
export const bundledEditors: readonly RegisteredEditor[] = [boxEditorModule, poseEditorModule];

function draftFields(schema: unknown): string[] | undefined {
	if (typeof schema !== 'object' || schema === null) return undefined;
	const { properties, required } = schema as { properties?: unknown; required?: unknown };
	if (Array.isArray(required) && required.every((field) => typeof field === 'string'))
		return required;
	if (typeof properties === 'object' && properties !== null) return Object.keys(properties);
	return undefined;
}

export function resolveKind(
	capability: KindCapability,
	modules: readonly RegisteredEditor[] = bundledEditors
): KindEditing {
	const name = capability.displayName;
	const sameKind = modules.filter((module) => module.key.id === capability.key.id);
	if (!sameKind.length)
		return {
			status: 'readOnly',
			capability,
			reason: 'unknownKind',
			message: copy.unknownKind(name)
		};
	const editor = sameKind.find((module) => module.key.revision === capability.key.revision);
	if (!editor)
		return {
			status: 'readOnly',
			capability,
			reason: 'unsupportedRevision',
			message: copy.unsupportedRevision(name)
		};
	const fields = draftFields(capability.draftSchema);
	if (!fields || editor.draftFields.some((field) => !fields.includes(field)))
		return {
			status: 'readOnly',
			capability,
			reason: 'schemaMismatch',
			message: copy.schemaMismatch(name)
		};
	return { status: 'editable', capability, editor };
}

/** Every kind the server lists, in its order. Unknown kinds stay listable, read-only. */
export function resolveKinds(
	manifest: CapabilityManifest,
	modules: readonly RegisteredEditor[] = bundledEditors
): KindEditing[] {
	return manifest.kinds.map((capability) => resolveKind(capability, modules));
}

/** The editing decision for one kind ID, or undefined when the server does not list it. */
export function editingFor(
	manifest: CapabilityManifest,
	kindId: string,
	modules: readonly RegisteredEditor[] = bundledEditors
): KindEditing | undefined {
	const capability = manifest.kinds.find((kind) => kind.key.id === kindId);
	return capability ? resolveKind(capability, modules) : undefined;
}
