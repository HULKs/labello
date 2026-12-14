// Fails when the production bundle is not a static single-page build or still
// carries development scenario code. Run after `npm run build`.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const root = new URL('../build/', import.meta.url).pathname;

// Markers unique to MSW, the development scenarios and opt-in visual evidence.
const forbidden = [
	'mockServiceWorker',
	'setupWorker',
	'labello.dev.scenario',
	'scenario-csrf-placeholder',
	'Development scenarios',
	'labelloScenario',
	'scenario-workspace-',
	'Labello component gallery',
	'Touchline components',
	'Labello canvas harness',
	'Labello pose harness',
	'Labello comparison harness',
	'synthetic-evidence-only',
	'Open the overlay controls with Enter'
];

/**
 * @param {string} directory
 * @returns {Promise<string[]>}
 */
async function files(directory) {
	const entries = await readdir(directory, { withFileTypes: true });
	const nested = await Promise.all(
		entries.map(async (entry) => {
			const path = join(directory, entry.name);
			return entry.isDirectory() ? files(path) : [path];
		})
	);
	return nested.flat();
}

/** @type {string[]} */
const failures = [];
try {
	if (!(await stat(join(root, 'index.html'))).isFile()) failures.push('index.html is missing');
} catch {
	failures.push('build/index.html is missing; run `npm run build` first');
}

const releaseTag = process.env.LABELLO_RELEASE_TAG?.trim();
const sourceCommit = process.env.LABELLO_SOURCE_COMMIT?.trim();
if (releaseTag && sourceCommit) {
	try {
		/** @type {unknown} */
		const manifest = JSON.parse(await readFile(join(root, '_app', 'version.json'), 'utf8'));
		if (
			!manifest ||
			typeof manifest !== 'object' ||
			!('version' in manifest) ||
			manifest.version !== `${releaseTag}-${sourceCommit}`
		) {
			failures.push('SvelteKit version differs from the release identity');
		}
	} catch {
		failures.push('Missing or invalid SvelteKit version for the release');
	}
}

for (const path of failures.length ? [] : await files(root)) {
	if (!/\.(html|js|css|json|txt|map)$/.test(path)) continue;
	const content = await readFile(path, 'utf8');
	for (const marker of forbidden) {
		if (content.includes(marker)) failures.push(`${path.slice(root.length)} contains ${marker}`);
	}
}

if (failures.length) {
	console.error(`Production bundle check failed:\n${failures.map((f) => `  ${f}`).join('\n')}`);
	process.exit(1);
}
console.log('Production bundle check passed: static entry present, no development scenarios.');
