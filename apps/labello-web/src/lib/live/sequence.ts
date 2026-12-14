/**
 * Continuity of one session event connection. Each frame's id is
 * `<server incarnation>:<connection-local sequence>`.
 *
 * - `start`: the first frame of a connection. The server always starts with
 *   `resync`; any other first frame means reads must be refetched anyway.
 * - `next`: exactly one after the previous frame.
 * - `repeat`: at or below the previous sequence; ignore it.
 * - `gap`: frames were lost, or the id is unreadable. Refetch everything.
 * - `restart`: the server process changed under the same connection.
 */
export type Continuity = 'start' | 'next' | 'repeat' | 'gap' | 'restart';

interface Position {
	incarnation: string;
	sequence: number;
}

function parse(id: string | undefined): Position | undefined {
	if (!id) return undefined;
	const split = id.lastIndexOf(':');
	if (split <= 0) return undefined;
	const digits = id.slice(split + 1);
	if (!/^[0-9]+$/.test(digits)) return undefined;
	const sequence = Number(digits);
	if (!Number.isSafeInteger(sequence) || sequence < 0) return undefined;
	return { incarnation: id.slice(0, split), sequence };
}

export class EventSequence {
	#last: Position | undefined;
	#started = false;

	/** A new connection begins; its sequence starts over. */
	reset(): void {
		this.#last = undefined;
		this.#started = false;
	}

	accept(id: string | undefined): Continuity {
		const position = parse(id);
		if (!this.#started) {
			this.#started = true;
			this.#last = position;
			return position ? 'start' : 'gap';
		}
		const last = this.#last;
		if (!position) return 'gap';
		this.#last = position;
		if (!last) return 'gap';
		if (position.incarnation !== last.incarnation) return 'restart';
		if (position.sequence <= last.sequence) {
			this.#last = last;
			return 'repeat';
		}
		return position.sequence === last.sequence + 1 ? 'next' : 'gap';
	}
}
