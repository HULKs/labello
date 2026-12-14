import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { searchForWorkspaceRoot, type Plugin, type ProxyOptions } from 'vite';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { msw } from 'msw/vite';

// The browser talks to `/api` on its own origin (F4). Caddy strips the prefix in
// production; the dev and preview servers do the same against a local Axum server.
const apiOrigin = process.env.LABELLO_API_ORIGIN ?? 'http://127.0.0.1:8080';
const contractRoot = fileURLToPath(new URL('../../crates/labello-contract', import.meta.url));

// The bundle's build identity (F10). Release builds set both; anything else is a
// development build, which never reloads itself on a server mismatch.
const releaseValue = (name: string): string | null => process.env[name]?.trim() || null;
const buildIdentity = {
	releaseTag: releaseValue('LABELLO_RELEASE_TAG'),
	sourceCommit: releaseValue('LABELLO_SOURCE_COMMIT')
};

const sameOriginApi: Record<string, ProxyOptions> = {
	'/api': {
		target: apiOrigin,
		// Keep the browser's Host and Origin so CSRF and cookie checks see the real origin.
		changeOrigin: false,
		rewrite: (path) => path.replace(/^\/api(?=\/|$)/, '') || '/'
	}
};

// The worker script exists only for the dev server and component tests. Production
// builds never emit it, which `npm run check:bundle` verifies.
const mockServiceWorker: Plugin = { ...msw({ mode: 'worker-only' }), apply: 'serve' };

export default defineConfig({
	define: { __LABELLO_BUILD__: JSON.stringify(buildIdentity) },
	plugins: [
		mockServiceWorker,
		tailwindcss(),
		sveltekit({
			// Avoid a build timestamp in the release entry point and version manifest.
			version: {
				name:
					buildIdentity.releaseTag && buildIdentity.sourceCommit
						? `${buildIdentity.releaseTag}-${buildIdentity.sourceCommit}`
						: undefined
			},
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			// A static single-page bundle: Caddy serves it with a fallback to the HTML entry
			// for history routes. There is no SSR server in production.
			adapter: adapter({ fallback: 'index.html', strict: true })
		})
	],
	server: {
		host: '127.0.0.1',
		// Matches the default `browserOrigins` in labello.server.example.toml.
		port: 8081,
		strictPort: true,
		// A browser can issue requests before or after its mock worker controls the page.
		proxy: process.env.LABELLO_SCENARIO_ONLY || process.env.VITEST ? {} : sameOriginApi,
		fs: { allow: [searchForWorkspaceRoot(process.cwd()), contractRoot] }
	},
	preview: {
		host: '127.0.0.1',
		port: 4173,
		strictPort: true,
		proxy: sameOriginApi
	},
	test: {
		expect: { requireAssertions: true },
		projects: [
			{
				extends: './vite.config.ts',
				optimizeDeps: {
					include: [
						'@lucide/svelte/icons/flame',
						'@lucide/svelte/icons/grip-vertical',
						'@lucide/svelte/icons/users'
					]
				},
				test: {
					name: 'component',
					api: { port: Number(process.env.LABELLO_VITEST_API_PORT ?? 23315) },
					browser: {
						enabled: true,
						provider: playwright(),
						headless: true,
						instances: [{ browser: 'chromium' }]
					},
					include: ['src/**/*.svelte.{test,spec}.{js,ts}'],
					setupFiles: ['src/lib/test/setup-component.ts']
				}
			},
			{
				extends: './vite.config.ts',
				test: {
					name: 'unit',
					environment: 'node',
					include: ['src/**/*.{test,spec}.{js,ts}'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});
