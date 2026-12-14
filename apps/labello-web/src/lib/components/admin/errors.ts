import type { ConfigurationEditor } from '#lib/admin/configuration-editor.svelte.js';
import { admin } from '#lib/strings/en.js';

/** The message for the field at a server path, if it has a problem. */
export function errorText(editor: ConfigurationEditor, path: string): string | undefined {
	const error = editor.errorAt(path);
	if (!error) return undefined;
	const peer = editor.staged?.labelClasses.find((entry) => entry.classId === error.params.classId);
	return admin.errors(error, peer?.name);
}
