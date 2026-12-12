import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
	const directory = mkdtempSync('/tmp/labello-report-test-');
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
