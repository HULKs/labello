// See https://svelte.dev/docs/kit/types#app.d.ts
declare global {
	interface Window {
		labelloTheme: {
			choices: Record<string, string>;
			current(): string;
			select(id: string): string;
		};
	}

	namespace App {
		// interface Error {}
		interface PageState {
			/** Set on the history entry an in-app overlay pushed, so closing it goes Back. */
			overlay?: true;
		}
	}

	/** This bundle's build identity, set at build time from the release environment. */
	const __LABELLO_BUILD__: { releaseTag: string | null; sourceCommit: string | null };
}

export {};
