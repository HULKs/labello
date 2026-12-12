import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { journeys, screens, type Area, type Screen } from './journeys.ts';

export type Source = { side: 'before' | 'after'; revision: string };
export const fixedTime = '2026-01-03T12:00:00Z';

export function hostedBase(input: string) {
	// Only plain HTTPS paths. No credentials, signed links or Markdown delimiters.
	assert(/^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[a-z0-9._-]+)*\/?$/i.test(input));
	const url = new URL(input);
	assert(!/\.(local|internal|localhost|test|invalid)$/.test(url.hostname));
	assert(!input.split('/').some((part) => part === '.' || part === '..'));
	return url.href.replace(/\/$/, '');
}

export function frames(area: Area, screen: Screen) {
	const { steps } = journeys[area];
	const states = steps.map(({ state, description }) => ({ state, description, extension: 'png' }));
	if (screen.name === 'desktop')
		states.push({
			state: 'motion',
			description: steps.map((step) => step.description).join(' → '),
			extension: 'webm'
		});
	return states.map((frame) => ({
		...frame,
		file: `${area}-${screen.name}-${frame.state}.${frame.extension}`
	}));
}

function read(directory: string, file: string) {
	const path = join(directory, file);
	assert(lstatSync(path).isFile());
	return readFileSync(path);
}

function report(directory: string, area: Area, sources: Source[], browser: string) {
	assert(typeof browser === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(browser));
	assert(
		sources.map((source) => source.side).join() ===
			(sources.length === 2 ? 'before,after' : 'after')
	);
	assert(new Set(sources.map((source) => source.revision)).size === sources.length);
	for (const source of sources) assert(/^[a-f0-9]{40}$/.test(source.revision));

	const captures = screens.flatMap((screen) =>
		frames(area, screen).flatMap((frame) =>
			sources.map((source) => {
				const { name, width, height, deviceScaleFactor } = screen;
				const file = `${source.side}-${frame.file}`;
				const bytes = read(directory, file);
				if (frame.extension === 'png') {
					assert(bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a');
					assert(bytes.readUInt32BE(16) === width * deviceScaleFactor);
					assert(bytes.readUInt32BE(20) === height * deviceScaleFactor);
				} else {
					assert(bytes.readUInt32BE(0) === 0x1a45dfa3);
				}
				return {
					side: source.side,
					revision: source.revision,
					state: frame.state,
					description: frame.description,
					viewport: { name, width, height },
					dpr: deviceScaleFactor,
					zoom: 100,
					file,
					sha256: createHash('sha256').update(bytes).digest('hex')
				};
			})
		)
	);
	return {
		schema: 1,
		area,
		scenario: journeys[area].scenario,
		browser: 'Chromium',
		browserVersion: browser,
		locale: 'en-US',
		timezone: 'UTC',
		fixedTime,
		theme: 'graphite',
		captures
	};
}

type Report = ReturnType<typeof report>;
function caption(data: Report, frame: Report['captures'][number]) {
	const { side, description, viewport, dpr, zoom, revision } = frame;
	return `${side} · ${data.area} / ${data.scenario} · ${description} · ${viewport.width}×${viewport.height} · DPR ${dpr} · ${zoom}% zoom · Chromium ${data.browserVersion} · ${revision}`;
}

function gallery(data: Report) {
	const columns = data.captures[0]?.side === 'before' ? 2 : 1;
	const title = data.area[0]!.toUpperCase() + data.area.slice(1);
	const revisions = data.captures
		.slice(0, columns)
		.map(({ side, revision }) => `<p>${side} <code>${revision}</code></p>`);
	const sections = [];
	for (let i = 0; i < data.captures.length; i += columns) {
		const { description, viewport, dpr, zoom } = data.captures[i]!;
		const items = data.captures.slice(i, i + columns).map((frame) => {
			const side = frame.side === 'before' ? 'Before' : 'After';
			const label = `${side} — ${description}`;
			const media = frame.file.endsWith('.png')
				? `<a href="${frame.file}"><img src="${frame.file}" alt="${label}"></a>`
				: `<video controls muted preload="metadata" src="${frame.file}" aria-label="${label}"></video>`;
			return `<figure><figcaption>${side} <code>${frame.revision.slice(0, 8)}</code></figcaption>${media}</figure>`;
		});
		sections.push(`<section><h2>${description}</h2>
<p>${viewport.width}×${viewport.height} at DPR ${dpr}, ${zoom}% zoom</p>
<div class="${viewport.name}">${items.join('\n')}</div></section>`);
	}
	return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Labello · ${title}</title>
<style>
body{background:#141517;color:#ececee;font:16px/1.5 "Atkinson Hyperlegible Next",system-ui,sans-serif;margin:clamp(16px,3vw,48px)}
h1,h2,p,figure{margin:0}h2{font-size:1.2rem}p,code{color:#a6a9b0;overflow-wrap:anywhere}
summary{cursor:pointer;color:#8cb6ff;padding-block:10px}:focus-visible{outline:3px solid #8cb6ff;outline-offset:3px}
section{margin-block:2rem}div{display:grid;grid-template-columns:repeat(${columns},minmax(0,1fr));gap:1.5rem;margin-top:1rem}
.phone{max-width:${columns * 414}px;margin-inline:auto}figcaption{padding:0.5rem 0.75rem;background:#27282c}
a,img,video{display:block;width:100%}img,video{outline:1px solid #35373c;outline-offset:-1px}
@media(max-width:700px){div{grid-template-columns:minmax(0,1fr)}.phone{max-width:390px}}
</style>
<h1>${title}</h1><p>Labello synthetic scenario ${data.scenario} in Chromium ${data.browserVersion}</p>
<details><summary>Full revisions</summary>${revisions.join('')}</details>
<main>${sections.join('\n')}</main></html>\n`;
}

// Derive every pair and filename from the journey, never from input JSON.
export function finish(
	directory: string,
	area: Area,
	sources: Source[],
	base?: string,
	capturedVersion?: string
) {
	const verify = capturedVersion === undefined;
	const version =
		capturedVersion ??
		(JSON.parse(read(directory, 'evidence.json').toString()) as Report).browserVersion;
	const data = report(directory, area, sources, version);
	const outputs = new Map([
		['evidence.json', JSON.stringify(data, null, 2) + '\n'],
		['index.html', gallery(data)]
	]);
	if (base) {
		const prefix = hostedBase(base);
		const visualEvidence = data.captures.map((frame) => ({
			file: frame.file,
			revision: frame.revision,
			caption: caption(data, frame),
			url: `${prefix}/${frame.file}`,
			sha256: frame.sha256
		}));
		const links = visualEvidence.map(({ caption, url }) => `- [${caption}](${url})`);
		outputs.set('PR.md', links.join('\n') + '\n');
		outputs.set('visualEvidence.json', JSON.stringify(visualEvidence, null, 2) + '\n');
	}
	const files = readdirSync(directory);
	// Hosted metadata may be added once, as a pair, after reviewing the media.
	assert(files.includes('PR.md') === files.includes('visualEvidence.json'));
	const expected = new Set([...outputs.keys(), ...data.captures.map((frame) => frame.file)]);
	assert(files.every((file) => expected.has(file)));
	for (const [file, content] of outputs) {
		if (verify && (file === 'index.html' || file === 'evidence.json' || files.includes(file))) {
			assert(read(directory, file).toString() === content);
		} else {
			writeFileSync(join(directory, file), content, { flag: 'wx' });
		}
	}
}
