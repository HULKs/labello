import { getContext, setContext } from 'svelte';

/**
 * Shell feedback (design-system.md, Toasts and live regions): one polite
 * region for status, one assertive region for errors that block the current
 * action, and toasts that never take focus.
 */
export interface Toast {
	id: number;
	message: string;
	tone: 'status' | 'error';
	action?: { label: string; run: () => void };
}

/** Undoable notices stay this long; errors stay until dismissed. */
export const toastDuration = 8000;

export class Feedback {
	polite = $state('');
	assertive = $state('');
	toasts = $state<Toast[]>([]);
	#next = 1;
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- timer handles, never rendered
	#timers = new Map<number, ReturnType<typeof setTimeout>>();

	/**
	 * Announce `message`. A repeat of the same text clears first, so assistive
	 * technology reads it again.
	 */
	announce(message: string, urgency: 'polite' | 'assertive' = 'polite'): void {
		const key = urgency === 'polite' ? 'polite' : 'assertive';
		if (this[key] === message) {
			this[key] = '';
			queueMicrotask(() => (this[key] = message));
		} else {
			this[key] = message;
		}
	}

	/** Show a toast and announce it through the matching region. Returns its ID. */
	toast(message: string, options: { tone?: Toast['tone']; action?: Toast['action'] } = {}): number {
		const tone = options.tone ?? 'status';
		const id = this.#next++;
		this.toasts = [...this.toasts, { id, message, tone, action: options.action }];
		this.announce(message, tone === 'error' ? 'assertive' : 'polite');
		if (tone === 'status')
			this.#timers.set(
				id,
				setTimeout(() => this.dismiss(id), toastDuration)
			);
		return id;
	}

	dismiss(id: number): void {
		clearTimeout(this.#timers.get(id));
		this.#timers.delete(id);
		this.toasts = this.toasts.filter((toast) => toast.id !== id);
	}
}

const feedbackKey = Symbol('labello-feedback');

export function provideFeedback(feedback: Feedback): Feedback {
	return setContext(feedbackKey, feedback);
}

/** The shell's feedback when a component may also render outside the shell. */
export function findFeedback(): Feedback | undefined {
	return getContext<Feedback | undefined>(feedbackKey);
}

export function useFeedback(): Feedback {
	const feedback = getContext<Feedback | undefined>(feedbackKey);
	if (!feedback) throw new Error('Shell feedback is not provided');
	return feedback;
}
