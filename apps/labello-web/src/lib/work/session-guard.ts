/**
 * What the shell needs from the tab's work coordinator around session and
 * build changes. Today's `BoxObjectsWork` implements it; the package 29
 * coordinator implements the same two members, so whichever lands second
 * only rewires the shell.
 *
 * Both wait on writes the coordinator has sent, independently of which
 * route or workspace is mounted: leaving the workspace never cancels a
 * command that is already on its way.
 */
export interface SessionGuard {
	/**
	 * Resolves once no write is in flight. `false` means input exists that is
	 * not yet saved on this device, so the page must not unload by itself.
	 */
	saveBarrier(): Promise<boolean>;
	/**
	 * Before this tab changes the session (sign-out): wait for writes, then
	 * leave the tab's work while the session still exists.
	 */
	prepareSessionChange(): Promise<void>;
}
