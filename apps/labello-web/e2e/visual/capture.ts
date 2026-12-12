import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { createServer } from 'vite';
import { journeys, screens, type Area, type Screen } from './journeys.ts';
import { fixedTime, frames, type Source } from './report.ts';

async function record(
	browser: Browser,
	origin: string,
	area: Area,
	screen: Screen,
	side: Source['side'],
	directory: string
) {
	const viewport = { width: screen.width, height: screen.height };
	const { scenario, steps } = journeys[area];
	const plan = frames(area, screen);
	const video = plan.find((frame) => frame.extension === 'webm');
	const context = await browser.newContext({
		baseURL: origin,
		viewport,
		deviceScaleFactor: screen.deviceScaleFactor,
		locale: 'en-US',
		timezoneId: 'UTC',
		acceptDownloads: false,
		recordVideo: video ? { dir: directory, size: viewport } : undefined
	});
	context.setDefaultTimeout(30_000);
	await context.route('**/*', (route) =>
		new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
	);
	const page = await context.newPage();
	const recording = page.video();
	try {
		await page.clock.setFixedTime(new Date(fixedTime));
		await page.goto(`/datasets/robots/${area}?scenario=${scenario}`);
		await page.waitForFunction(
			(name) =>
				window.labelloScenario !== undefined &&
				sessionStorage.getItem('labello.dev.scenario') === name,
			scenario
		);
		for (const [index, step] of steps.entries()) {
			console.log(`${side} · ${area} · ${screen.name} · ${step.state}`);
			await step.reach(page, screen.name === 'phone');
			await page.mouse.move(0, 0);
			await page.evaluate(async () => {
				await document.fonts.ready;
				await Promise.all(
					[...document.querySelectorAll<HTMLImageElement>('[data-testid="viewport"] img')].map(
						(img) => img.decode()
					)
				);
			});
			assert(
				await page.evaluate(
					({ width, height, deviceScaleFactor }) =>
						innerWidth === width &&
						innerHeight === height &&
						devicePixelRatio === deviceScaleFactor &&
						window.visualViewport?.scale === 1 &&
						document.documentElement.dataset.theme === 'graphite' &&
						document.documentElement.scrollWidth <= document.documentElement.clientWidth,
					screen
				)
			);
			// Give reviewers time to read each asserted state in the recording.
			if (video) await page.waitForTimeout(800);
			await page.screenshot({
				path: join(directory, `${side}-${plan[index]!.file}`),
				animations: 'disabled',
				caret: 'hide'
			});
		}
	} finally {
		await context.close();
	}
	if (video) {
		assert(recording);
		await recording.saveAs(join(directory, `${side}-${video.file}`));
		await recording.delete();
	}
}

export async function capture(
	area: Area,
	sources: (Source & { web: string })[],
	directory: string
) {
	const cwd = process.cwd();
	// Match the scenario suite even when invoked from a release build environment.
	process.env.LABELLO_RELEASE_TAG = 'scenario-web';
	delete process.env.LABELLO_SOURCE_COMMIT;
	const browser = await chromium.launch();
	try {
		for (const { web, side } of sources) {
			// Vite and SvelteKit resolve the checkout's config and contract fixtures from cwd.
			process.chdir(web);
			console.log(`${side} · ${area} · starting synthetic scenario`);
			const server = await createServer({
				envFile: false,
				logLevel: 'silent',
				server: {
					host: '127.0.0.1',
					port: 0,
					strictPort: true,
					hmr: false,
					ws: false,
					headers: {
						'Content-Security-Policy':
							"default-src 'self' blob: data: 'unsafe-inline' 'unsafe-eval'; connect-src 'self' blob: data:; frame-src 'none'; form-action 'none'"
					}
				},
				plugins: [
					{
						name: 'synthetic-evidence-only',
						// Service-worker requests can bypass Playwright routing. Remove the API proxy at its source.
						config(config) {
							delete config.server?.proxy;
						}
					}
				]
			});
			try {
				assert(!server.config.server.proxy);
				await server.listen();
				const address = server.httpServer?.address();
				assert(address && typeof address === 'object' && address.address === '127.0.0.1');
				for (const screen of screens)
					await record(browser, `http://127.0.0.1:${address.port}`, area, screen, side, directory);
			} finally {
				await server.close();
			}
		}
		return browser.version();
	} finally {
		process.chdir(cwd);
		await browser.close();
	}
}
