import { defineConfig, devices } from '@playwright/test';
import { liveApiPort, liveWebPort } from './e2e/live/ports';

// Journeys against a disposable real Axum server. The release bundle is
// served by `vite preview`, which proxies `/api` to that server on the same
// origin, as Caddy does in production.
export default defineConfig({
	testDir: 'e2e/live',
	testMatch: '*.live.ts',
	forbidOnly: !!process.env.CI,
	retries: 0,
	workers: 1,
	reporter: process.env.CI ? 'line' : 'list',
	globalSetup: './e2e/live/server.ts',
	use: {
		baseURL: `http://127.0.0.1:${liveWebPort}`,
		// These journeys hold a real session. Traces, videos and HAR files record
		// request headers, cookies and bodies, so a failure would retain the CSRF
		// value and session cookie. Keep only a screenshot and the error context
		// (an accessibility snapshot of the page), which show neither.
		trace: 'off',
		video: 'off',
		screenshot: 'only-on-failure'
	},
	projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
	webServer: {
		command: `npm run build && npx vite preview --port ${liveWebPort} --strictPort`,
		url: `http://127.0.0.1:${liveWebPort}/`,
		reuseExistingServer: false,
		timeout: 180_000,
		env: {
			LABELLO_RELEASE_TAG: process.env.LABELLO_RELEASE_TAG ?? 'journey-web',
			LABELLO_API_ORIGIN: `http://127.0.0.1:${liveApiPort}`
		}
	}
});
