import type { BuildIdentity } from '#lib/api/contract.js';

/**
 * The identity this bundle was built with. The release build sets
 * `LABELLO_RELEASE_TAG` and `LABELLO_SOURCE_COMMIT`; development builds
 * have neither and never reload themselves.
 */
export const clientBuild: BuildIdentity = __LABELLO_BUILD__;

export function isKnownBuild(build: BuildIdentity): boolean {
	return build.releaseTag !== null || build.sourceCommit !== null;
}

/** A stable key for one build, used to remember which target this tab already tried. */
export function buildKey(build: BuildIdentity): string {
	return `${build.releaseTag ?? '-'}@${build.sourceCommit ?? '-'}`;
}

/**
 * Releases ship in lockstep (F10): a known server build that differs from
 * this bundle's known build means this tab runs an outdated client.
 */
export function buildsDiffer(client: BuildIdentity, server: BuildIdentity): boolean {
	return isKnownBuild(client) && isKnownBuild(server) && buildKey(client) !== buildKey(server);
}

export function shortCommit(commit: string | null): string | null {
	return commit ? commit.slice(0, 12) : null;
}

/** Load this tab again from the server, which serves the current bundle. */
export function reloadPage(): void {
	location.reload();
}
