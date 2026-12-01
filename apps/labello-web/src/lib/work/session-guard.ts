/**
 * Whether unloading the page now would lose work. `saving`: a write is on its
 * way to the server or to device storage. `unsaved`: input exists that is not
 * yet saved on this device.
 */
export type BarrierState = 'clear' | 'saving' | 'unsaved';

/**
 * Why a guard could not clear. `unsaved`: input exists that is not yet saved
 * on this device. `failed`: the coordinator could not tell (it threw, or a
 * save failed), so nothing may assume the work is safe.
 */
export type GuardFailure = 'unsaved' | 'failed';

/** Every guard answers explicitly; a failure is never a silent `void`. */
export type GuardResult = { ok: true } | { ok: false; reason: GuardFailure };

export const guardCleared: GuardResult = { ok: true };

/**
 * What the shell needs from the tab's work coordinator around session and
 * build changes. Today's `BoxObjectsWork` implements it; the package 29
 * coordinator implements the same two members, so whichever lands second
 * only rewires the shell.
 *
 * Both wait on writes the coordinator has sent, independently of which
 * route or workspace is mounted: leaving the workspace never cancels a
 * command that is already on its way. Neither proceeds over unsaved work on
 * its own: it reports `{ ok: false }` and the shell asks the user.
 */
export interface SessionGuard {
	/** What the guard holds right now. Reactive: read it in an effect or derived. */
	state(): BarrierState;
	/** Resolves once no write is in flight, or says why the page must not unload. */
	saveBarrier(): Promise<GuardResult>;
	/**
	 * Before this tab changes the session (sign-out): wait for writes, then
	 * leave the tab's work while the session still exists. On `{ ok: false }`
	 * the work is left in place.
	 */
	prepareSessionChange(): Promise<GuardResult>;
}

/**
 * Await a guard call and turn a rejection into an explicit failure, so a
 * coordinator that reports unsaved work by throwing (or fails unexpectedly)
 * is never read as clear.
 */
export async function settleGuard(call: () => Promise<GuardResult>): Promise<GuardResult> {
	try {
		const result = await call();
		return result?.ok === true || result?.ok === false ? result : { ok: false, reason: 'failed' };
	} catch (error) {
		return { ok: false, reason: isUnsavedWork(error) ? 'unsaved' : 'failed' };
	}
}

function isUnsavedWork(error: unknown): boolean {
	return error instanceof Error && error.name === 'UnsavedWorkError';
}

/** How long a wait may run before the user is offered a choice. */
export const stallAfter = 15_000;

export type Within<T> = { settled: true; value: T } | { settled: false };

/** `pending`'s value if it settles within `ms`, otherwise `{ settled: false }`. It keeps running. */
export function within<T>(
	pending: Promise<T>,
	ms: number,
	after: (ms: number, run: () => void) => () => void = defaultAfter
): Promise<Within<T>> {
	return new Promise((resolve, reject) => {
		const cancel = after(ms, () => resolve({ settled: false }));
		pending.then(
			(value) => {
				cancel();
				resolve({ settled: true, value });
			},
			(error: unknown) => {
				cancel();
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		);
	});
}

function defaultAfter(ms: number, run: () => void): () => void {
	const handle = setTimeout(run, ms);
	return () => clearTimeout(handle);
}
