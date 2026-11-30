import { writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

// Dense-scene measurements for the SVG canvas (decision 04: benchmark early).
// They record numbers for the PR and for package 42, which qualifies them on
// target hardware; the assertions here only catch leaks and gross regressions.
// LABELLO_CANVAS_PERF_COUNTS="250,1000" chooses the scene sizes and
// LABELLO_CANVAS_PERF_OUT a JSON file for the results.

const counts = (process.env.LABELLO_CANVAS_PERF_COUNTS ?? '250,1000')
	.split(',')
	.map(Number)
	.filter((count) => count > 0);
const claims = Number(process.env.LABELLO_CANVAS_PERF_CLAIMS ?? 30);
const results: Record<string, unknown>[] = [];

interface Harness {
	editor: {
		draft: {
			objects: { id: string; rect: { x: number; y: number; width: number; height: number } }[];
		};
		select(id: string): void;
		hover(input: unknown, frame: unknown): string;
	};
	controller: { frame?: { transform: { scale: number; offsetX: number; offsetY: number } } };
	source: { phase: string; liveUrls: number };
	claim(count: number): Promise<void>;
}

declare global {
	interface Window {
		labelloCanvas: Harness;
		perfSamples?: { latency: number[]; frames: number[]; recording: boolean };
	}
}

async function ready(page: Page, url: string) {
	await page.goto(url);
	await page.waitForFunction(
		() => window.labelloCanvas?.source.phase === 'ready' && !!window.labelloCanvas.controller.frame
	);
}

function percentile(values: number[], p: number): number {
	if (!values.length) return Number.NaN;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

const round = (value: number, digits = 2) => Number(value.toFixed(digits));

async function instrument(page: Page) {
	await page.evaluate(() => {
		const samples = { latency: [] as number[], frames: [] as number[], recording: false };
		window.perfSamples = samples;
		// Input to the first task after the next frame: the update is on screen by then.
		window.addEventListener(
			'pointermove',
			(event) => {
				if (!samples.recording) return;
				const start = event.timeStamp;
				requestAnimationFrame(() =>
					setTimeout(() => samples.latency.push(performance.now() - start))
				);
			},
			{ capture: true }
		);
		const tick = (now: number) => {
			if (samples.recording) samples.frames.push(now);
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
}

async function drag(
	page: Page,
	from: { x: number; y: number },
	to: { x: number; y: number },
	steps: number
) {
	await page.evaluate(() => {
		window.perfSamples!.recording = true;
		window.perfSamples!.latency.length = 0;
		window.perfSamples!.frames.length = 0;
	});
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(to.x, to.y, { steps });
	await page.mouse.up();
	// Let the last frame land.
	await page.evaluate(
		() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50)))
	);
	return page.evaluate(() => {
		window.perfSamples!.recording = false;
		return { latency: [...window.perfSamples!.latency], frames: [...window.perfSamples!.frames] };
	});
}

function frameStats(frames: number[]) {
	const intervals = frames.slice(1).map((time, index) => time - frames[index]!);
	const budget = 1000 / 60;
	const dropped = intervals.reduce(
		(sum, gap) => sum + Math.max(0, Math.round(gap / budget) - 1),
		0
	);
	return { frames: frames.length, dropped, longestMs: round(Math.max(0, ...intervals)) };
}

async function heap(page: Page) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('HeapProfiler.collectGarbage');
	await cdp.send('HeapProfiler.collectGarbage');
	const { usedSize } = await cdp.send('Runtime.getHeapUsage');
	await cdp.send('Performance.enable');
	const { metrics } = await cdp.send('Performance.getMetrics');
	await cdp.detach();
	const nodes = metrics.find((metric) => metric.name === 'Nodes')?.value ?? 0;
	return { usedMB: round(usedSize / 1024 / 1024), nodes };
}

test.describe('canvas performance', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });
	test.describe.configure({ mode: 'serial' });

	for (const count of counts) {
		test(`dense scene with ${count} boxes`, async ({ page }, testInfo) => {
			test.setTimeout(180_000);
			await ready(page, `/dev/canvas?scene=dense&count=${count}`);
			await instrument(page);
			const surface = (await page.getByTestId('viewport').boundingBox())!;

			// Hit testing: the editor's hover path over random points.
			const hits = await page.evaluate(() => {
				const { editor, controller } = window.labelloCanvas;
				const frame = controller.frame!;
				let seed = 7;
				const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
				const points = Array.from({ length: 5000 }, () => ({
					point: { x: random() * 1600, y: random() * 1200 },
					pointer: 'mouse'
				}));
				const start = performance.now();
				for (const input of points) editor.hover(input, frame);
				return ((performance.now() - start) / points.length) * 1000;
			});

			// Pointer press to selection on screen.
			const target = await page.evaluate(() => {
				const { editor, controller } = window.labelloCanvas;
				const object = editor.draft.objects.find((candidate) => candidate.id === 'obj-0')!;
				const t = controller.frame!.transform;
				return {
					x: (object.rect.x + object.rect.width / 2) * t.scale + t.offsetX,
					y: (object.rect.y + object.rect.height / 2) * t.scale + t.offsetY
				};
			});
			const pressStart = Date.now();
			await page.mouse.click(surface.x + target.x, surface.y + target.y);
			await expect(page.locator('[data-active="true"]')).toHaveCount(1);
			const pressToSelectMs = Date.now() - pressStart;

			// Dense input: move the selected box, then draw a new one, 120 moves each.
			const move = await drag(
				page,
				{ x: surface.x + target.x, y: surface.y + target.y },
				{ x: surface.x + target.x + 200, y: surface.y + target.y + 120 },
				120
			);
			const create = await drag(
				page,
				{ x: surface.x + 40, y: surface.y + 40 },
				{ x: surface.x + surface.width - 60, y: surface.y + surface.height - 60 },
				120
			);
			const latency = [...move.latency, ...create.latency];

			// Repeated claims: a new frame and a new dense draft each time.
			await page.evaluate((n) => window.labelloCanvas.claim(n), count);
			const before = await heap(page);
			for (let claim = 0; claim < claims; claim += 1)
				await page.evaluate((n) => window.labelloCanvas.claim(n), count);
			const after = await heap(page);
			const liveUrls = await page.evaluate(() => window.labelloCanvas.source.liveUrls);

			const result = {
				boxes: count,
				hitTestMicroseconds: round(hits, 3),
				pressToSelectMs,
				inputToNextFrameMs: {
					samples: latency.length,
					p50: round(percentile(latency, 50)),
					p95: round(percentile(latency, 95)),
					max: round(Math.max(...latency))
				},
				moveFrames: frameStats(move.frames),
				createFrames: frameStats(create.frames),
				heapAfterFirstClaim: before,
				heapAfterClaims: { claims, ...after },
				liveObjectUrls: liveUrls
			};
			results.push(result);
			console.log(`canvas perf ${JSON.stringify(result)}`);
			await testInfo.attach(`canvas-perf-${count}`, {
				body: JSON.stringify(result, null, 2),
				contentType: 'application/json'
			});

			// Only leaks and gross regressions fail here; package 42 sets budgets.
			expect(liveUrls).toBe(1);
			expect(after.nodes).toBeLessThan(before.nodes * 1.1 + 200);
			expect(after.usedMB).toBeLessThan(before.usedMB * 1.5 + 8);
			expect(percentile(latency, 95)).toBeLessThan(500);
		});
	}

	test.afterAll(async () => {
		const out = process.env.LABELLO_CANVAS_PERF_OUT;
		if (out) await writeFile(out, JSON.stringify(results, null, 2));
	});
});
