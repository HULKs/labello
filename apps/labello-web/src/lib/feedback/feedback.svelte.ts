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
	#epoch = 0;
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- timer handles, never rendered
	#timers = new Map<number, ReturnType<typeof setTimeout>>();

	/** Components capture a sender once. Late answers cannot publish into another session. */
	sender(): Pick<Feedback, 'announce' | 'toast'> {
		const epoch = this.#epoch;
		return {
			announce: (message, urgency) => {
				if (epoch === this.#epoch) this.announce(message, urgency);
			},
			toast: (message, options) => (epoch === this.#epoch ? this.toast(message, options) : 0)
		};
	}

	reset(): void {
		this.#epoch += 1;
		for (const timer of this.#timers.values()) clearTimeout(timer);
		this.#timers.clear();
		this.toasts = [];
		this.polite = '';
		this.assertive = '';
	}

	/**
	 * Announce `message`. A repeat of the same text clears first, so assistive
	 * technology reads it again.
	 */
	announce(message: string, urgency: 'polite' | 'assertive' = 'polite'): void {
		const key = urgency === 'polite' ? 'polite' : 'assertive';
		if (this[key] === message) {
			this[key] = '';
			const epoch = this.#epoch;
			queueMicrotask(() => {
				if (epoch === this.#epoch && !this[key]) this[key] = message;
			});
		} else {
			this[key] = message;
		}
	}

	/** Show a toast and announce it through the matching region. Returns its ID. */
	toast(message: string, options: { tone?: Toast['tone']; action?: Toast['action'] } = {}): number {
		const tone = options.tone ?? 'status';
		const id = this.#next++;
		const epoch = this.#epoch;
		const action = options.action && {
			label: options.action.label,
			run: () => {
				if (epoch === this.#epoch) options.action?.run();
			}
		};
		this.toasts = [...this.toasts, { id, message, tone, action }];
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
export function findFeedback(): ReturnType<Feedback['sender']> | undefined {
	return getContext<Feedback | undefined>(feedbackKey)?.sender();
}

export function useFeedback(): ReturnType<Feedback['sender']> {
	const feedback = findFeedback();
	if (!feedback) throw new Error('Shell feedback is not provided');
	return feedback;
}
