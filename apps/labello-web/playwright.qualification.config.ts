import { defineConfig, devices } from '@playwright/test';
import live from './playwright.live.config';

// The release frontend and Axum fixture are identical to the canonical live suite.
// Each case seeds its own data, including when several engines share the server.
export default defineConfig(live, {
	testDir: 'e2e/qualification',
	testMatch: '*.qualify.ts',
	workers: 1,
	retries: 0,
	projects: [
		{ name: 'chromium', use: { ...devices['Desktop Chrome'] } },
		{ name: 'firefox', use: { ...devices['Desktop Firefox'] } },
		{ name: 'webkit', use: { ...devices['Desktop Safari'] } }
	]
});
