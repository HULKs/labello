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
 * The contract between the shell and the tab's work coordinator around
 * session and build changes. It is the one shared definition: today's
 * `BoxObjectsWork` and the package 29 coordinator both implement it, and
 * `sessionGuardContract` (`session-guard.contract.ts`) checks any
 * implementation against it.
 *
 * - `state()` is reactive and reports what the guard holds right now; the
 *   shell's save barrier shows it and holds the managed reload while it is
 *   not `clear`.
 * - `saveBarrier()` resolves once no write the coordinator sent is in
 *   flight, independently of which route or workspace is mounted: leaving
 *   the workspace never cancels a command already on its way.
 * - `prepareSessionChange()` runs before this tab signs out: it waits for
 *   writes, then leaves the tab's work while the session still exists. On
 *   `{ ok: false }` the work stays in place.
 *
 * Both hooks always resolve a `GuardResult`. Neither proceeds over unsaved
 * work on its own: it reports `{ ok: false }` and the shell asks the user.
 * The shell fails closed: a rejection, `undefined` or any other value counts
 * as `{ ok: false, reason: 'failed' }`.
 */
export interface SessionGuard {
	state(): BarrierState;
	saveBarrier(): Promise<GuardResult>;
	prepareSessionChange(): Promise<GuardResult>;
}

/** Whether `value` is a well-formed `GuardResult`. */
export function isGuardResult(value: unknown): value is GuardResult {
	if (typeof value !== 'object' || value === null) return false;
	const result = value as { ok?: unknown; reason?: unknown };
	return (
		result.ok === true ||
		(result.ok === false && (result.reason === 'unsaved' || result.reason === 'failed'))
	);
}

const failed: GuardResult = { ok: false, reason: 'failed' };

/**
 * Await a guard call and fail closed: a rejection or anything but a
 * well-formed `GuardResult` is `failed`, never clear.
 */
export async function settleGuard(call: () => Promise<GuardResult>): Promise<GuardResult> {
	try {
		const result: unknown = await call();
		return isGuardResult(result) ? result : failed;
	} catch {
		return failed;
	}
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
