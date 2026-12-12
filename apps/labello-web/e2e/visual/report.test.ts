import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { screens } from './journeys.ts';
import { finish, frames, hostedBase, type Source } from './report.ts';

const pair: Source[] = [
	{ side: 'before', revision: 'a'.repeat(40) },
	{ side: 'after', revision: 'b'.repeat(40) }
];
const host = 'https://artifacts.example.org/labello/run';
const version = '150.0.0.1';

function fixture(t: TestContext, sources = pair) {
	const directory = mkdtempSync('/tmp/labello-evidence-');
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	// Only the signature and viewport header matter to the report validator.
	for (const screen of screens) {
		const png = Buffer.alloc(24);
		png.write('89504e470d0a1a0a', 0, 'hex');
		png.writeUInt32BE(screen.width * screen.deviceScaleFactor, 16);
		png.writeUInt32BE(screen.height * screen.deviceScaleFactor, 20);
		for (const frame of frames('inspect', screen)) {
			for (const { side } of sources)
				writeFileSync(
					join(directory, `${side}-${frame.file}`),
					frame.extension === 'png' ? png : Buffer.from('1a45dfa3', 'hex')
				);
		}
	}
	finish(directory, 'inspect', sources, undefined, version);
	return directory;
}

await test('rechecks the pair before generating hosted links for the gallery files', (t) => {
	const directory = fixture(t);
	finish(directory, 'inspect', pair, host + '/');
	finish(directory, 'inspect', pair, host);
	const markdown = readFileSync(join(directory, 'PR.md'), 'utf8');
	assert.equal(markdown.trim().split('\n').length, 10);
	assert(markdown.includes(host + '/before-inspect-phone-overlays.png'));
	assert(markdown.includes(host + '/after-inspect-desktop-motion.webm'));
	assert(markdown.includes('390×844 · DPR 3 · 100% zoom'));
	assert(!markdown.includes(directory));
	const gallery = readFileSync(join(directory, 'index.html'), 'utf8');
	assert(!gallery.includes(host));
	assert.equal(gallery.match(/<section>/g)?.length, 5);
	assert.equal(gallery.match(/<figure>/g)?.length, 10);
	const rows = JSON.parse(readFileSync(join(directory, 'visualEvidence.json'), 'utf8')) as {
		file: string;
		caption: string;
		sha256: string;
		url: string;
		revision: string;
	}[];
	assert.equal(rows.length, 10);
	for (const item of rows) {
		assert(markdown.includes(`[${item.caption}](${item.url})`));
		assert.equal(item.url, host + '/' + item.file);
		assert.equal(item.revision, pair[item.file.startsWith('before-') ? 0 : 1]!.revision);
		assert.match(item.sha256, /^[0-9a-f]{64}$/);
	}
	assert.throws(() => finish(directory, 'inspect', pair, host + '/other'));
	rmSync(join(directory, 'visualEvidence.json'));
	assert.throws(() => finish(directory, 'inspect', pair, host));
});

await test('rejects stale commits, wrong scenarios, duplicate revisions and missing sides', (t) => {
	const directory = fixture(t);
	const after = pair.slice(1);
	assert.throws(() => finish(directory, 'inspect', pair.toReversed()));
	assert.throws(() =>
		finish(
			directory,
			'inspect',
			pair.map((source) => ({ ...source, revision: 'a'.repeat(40) }))
		)
	);
	assert.throws(() =>
		finish(
			directory,
			'inspect',
			pair.map((source) => ({
				...source,
				revision: source.side === 'after' ? 'c'.repeat(40) : source.revision
			}))
		)
	);
	assert.throws(() => finish(directory, 'review', pair));
	assert.throws(() => finish(directory, 'inspect', after));
	const single = fixture(t, after);
	finish(single, 'inspect', after);
	assert.throws(() => finish(single, 'inspect', pair));
});

await test('rejects unexpected outputs, edits, swapped dimensions, missing media and symlinks', (t) => {
	const directory = fixture(t);
	const check = () => finish(directory, 'inspect', pair, host);
	const path = join(directory, 'before-inspect-desktop-viewer.png');
	const phone = join(directory, 'before-inspect-phone-viewer.png');
	const extra = join(directory, 'extra');
	writeFileSync(extra, '');
	assert.throws(check);
	rmSync(extra);
	writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.of(1)]));
	assert.throws(check);
	writeFileSync(path, readFileSync(phone));
	assert.throws(check);
	rmSync(path);
	assert.throws(check);
	symlinkSync(join(directory, 'after-inspect-desktop-viewer.png'), path);
	assert.throws(check);
});

await test('rejects manifest edits and unsafe host syntax', (t) => {
	const directory = fixture(t);
	const manifest = join(directory, 'evidence.json');
	writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('"zoom": 100', '"zoom": 200'));
	assert.throws(() => finish(directory, 'inspect', pair, host));
	for (const url of [
		'http://example.org',
		'https://127.0.0.1',
		'https://localhost',
		'https://a.internal',
		host + '?a',
		host + '#b',
		host + '/../x',
		host + ')',
		host + '%20'
	])
		assert.throws(() => hostedBase(url));
});

await test('npm keeps accepted and rejected hosting values out of output and debug logs', (t) => {
	// Use a clean fixture with its own Git lock. The parent suite can already hold the clone lock.
	const root = mkdtempSync('/tmp/labello-npm-test-');
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const cwd = join(root, 'apps/labello-web');
	mkdirSync(cwd, { recursive: true });
	const web = join(import.meta.dirname, '../..');
	copyFileSync(join(web, 'package.json'), join(cwd, 'package.json'));
	for (const name of ['node_modules', 'e2e']) symlinkSync(join(web, name), join(cwd, name));
	const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
	git('init', '-q', root);
	git('add', '-f', 'package.json', 'node_modules', 'e2e');
	git(
		'-c',
		'user.name=Test',
		'-c',
		'user.email=test@example.org',
		'commit',
		'--no-gpg-sign',
		'-qm',
		'fixture'
	);
	const revision = git('rev-parse', 'HEAD');

	for (const valid of [true, false]) {
		const directory = fixture(t, [{ side: 'after', revision }]);
		const cache = join(root, '.git', valid ? 'valid' : 'invalid');
		const logs = join(cache, '_logs');
		const result = spawnSync(
			'npm',
			['run', 'evidence', '--', 'verify', 'inspect', '--dir', directory],
			{
				cwd,
				encoding: 'utf8',
				timeout: 20000,
				env: {
					...process.env,
					npm_config_cache: cache,
					npm_config_logs_dir: logs,
					npm_config_logs_max: '5',
					LABELLO_EVIDENCE_BASE_URL: valid ? host : host + '?synthetic-probe'
				}
			}
		);
		const files = readdirSync(logs).filter((name) => name.endsWith('.log'));
		assert(files.length > 0);
		for (const output of [
			result.stdout,
			result.stderr,
			...files.map((file) => readFileSync(join(logs, file), 'utf8'))
		]) {
			assert(!output.includes('artifacts.example.org'));
			assert(!output.includes('synthetic-probe'));
		}
		assert.equal(result.status, valid ? 0 : 1);
		const markdown = join(directory, 'PR.md');
		assert.equal(existsSync(markdown), valid);
		if (valid)
			assert(readFileSync(markdown, 'utf8').includes(host + '/after-inspect-desktop-viewer.png'));
	}
});
