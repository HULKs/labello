import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { capture } from './capture.ts';
import { journeys, type Area } from './journeys.ts';
import { finish, hostedBase, type Source } from './report.ts';

function git(root: string, ...args: string[]) {
	return execFileSync('git', args, {
		cwd: root,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'ignore']
	}).trim();
}

function source(root: string, side: Source['side']) {
	assert(git(root, 'rev-parse', '--show-toplevel') === root);
	assert(
		git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir') ===
			git('.', 'rev-parse', '--path-format=absolute', '--git-common-dir')
	);
	assert(!git(root, 'status', '--porcelain', '--untracked-files=all'));
	const web = join(root, 'apps/labello-web');
	return { web, side, revision: git(root, 'rev-parse', 'HEAD') };
}

let stage =
	'arguments (use inspect, annotate, review, compare <area> --before <checkout>, or verify <area> --dir <bundle>)';
async function run() {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: { before: { type: 'string' }, dir: { type: 'string' } }
	});
	const compare = positionals[0] === 'compare';
	const verify = positionals[0] === 'verify';
	assert(positionals.length === (compare || verify ? 2 : 1));
	const area = positionals.at(-1) as Area;
	assert(Object.hasOwn(journeys, area));
	assert(verify === !!values.dir && (verify || compare === !!values.before));
	// npm records command arguments before validation. Keep the hosting address
	// out of argv and out of the environment passed to Git, Vite and Chromium.
	const address = process.env.LABELLO_EVIDENCE_BASE_URL;
	delete process.env.LABELLO_EVIDENCE_BASE_URL;
	const base = address === undefined ? undefined : hostedBase(address);
	stage = 'source checks (use clean worktrees of this clone at distinct commits)';
	const sources = [
		...(values.before ? [source(realpathSync(values.before), 'before')] : []),
		source(resolve('../..'), 'after')
	];
	assert(new Set(sources.map((item) => item.revision)).size === sources.length);
	const prefix = '/tmp/labello-evidence-';
	if (verify && values.dir) {
		stage = 'verification (check revisions, base URL, files and digests)';
		const directory = realpathSync(values.dir);
		assert(/^\/tmp\/labello-evidence-[A-Za-z0-9]{6}$/.test(directory));
		finish(directory, area, sources, base);
		console.log(`Verified ${directory}`);
		return;
	}
	const directory = mkdtempSync(prefix);
	try {
		stage =
			'capture (check npm ci in each checkout, Chromium installation and the last reported step)';
		const version = await capture(area, sources, directory);
		stage = 'source recheck';
		for (const item of sources)
			assert.deepEqual(source(resolve(item.web, '../..'), item.side), item);
		stage = 'artifact validation';
		finish(directory, area, sources, base, version);
		console.log(`Evidence saved in ${directory}`);
	} catch (error) {
		rmSync(directory, { recursive: true, force: true });
		throw error;
	}
}

// Playwright exceptions can include page text, URLs and request details.
try {
	await run();
} catch {
	console.error(`Evidence failed during ${stage}.`);
	process.exitCode = 1;
}
