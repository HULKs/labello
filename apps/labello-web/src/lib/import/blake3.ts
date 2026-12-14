/**
 * BLAKE3 (default hash mode, 32-byte output) in plain TypeScript, for the
 * import upload: the server requires each file's full digest and each chunk's
 * digest (docs/import.md, Source transports). Incremental, so a file streams
 * through it in slices without being held in memory.
 */

const IV = new Uint32Array([
	0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);
const MSG_PERMUTATION = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];
const BLOCK_LEN = 64;
const CHUNK_LEN = 1024;
const CHUNK_START = 1;
const CHUNK_END = 2;
const PARENT = 4;
const ROOT = 8;

// Message word schedule for each of the seven rounds, precomputed.
const SCHEDULE: number[][] = (() => {
	const rounds: number[][] = [];
	let order = Array.from({ length: 16 }, (_, index) => index);
	for (let round = 0; round < 7; round += 1) {
		rounds.push(order);
		order = MSG_PERMUTATION.map((index) => order[index]!);
	}
	return rounds;
})();

const state = new Uint32Array(16);

function g(a: number, b: number, c: number, d: number, x: number, y: number) {
	const s = state;
	s[a] = (s[a]! + s[b]! + x) | 0;
	let t = s[d]! ^ s[a];
	s[d] = (t >>> 16) | (t << 16);
	s[c] = (s[c]! + s[d]) | 0;
	t = s[b]! ^ s[c];
	s[b] = (t >>> 12) | (t << 20);
	s[a] = (s[a] + s[b] + y) | 0;
	t = s[d] ^ s[a];
	s[d] = (t >>> 8) | (t << 24);
	s[c] = (s[c] + s[d]) | 0;
	t = s[b] ^ s[c];
	s[b] = (t >>> 7) | (t << 25);
}

/** The compression function; writes the first eight output words into `out`. */
function compress(
	cv: Uint32Array,
	block: Uint32Array,
	counter: number,
	blockLen: number,
	flags: number,
	out: Uint32Array
): void {
	const s = state;
	s.set(cv, 0);
	s[8] = IV[0]!;
	s[9] = IV[1]!;
	s[10] = IV[2]!;
	s[11] = IV[3]!;
	s[12] = counter >>> 0;
	s[13] = Math.floor(counter / 0x1_0000_0000) >>> 0;
	s[14] = blockLen;
	s[15] = flags;
	for (const order of SCHEDULE) {
		const m = (index: number) => block[order[index]!]!;
		g(0, 4, 8, 12, m(0), m(1));
		g(1, 5, 9, 13, m(2), m(3));
		g(2, 6, 10, 14, m(4), m(5));
		g(3, 7, 11, 15, m(6), m(7));
		g(0, 5, 10, 15, m(8), m(9));
		g(1, 6, 11, 12, m(10), m(11));
		g(2, 7, 8, 13, m(12), m(13));
		g(3, 4, 9, 14, m(14), m(15));
	}
	for (let index = 0; index < 8; index += 1) out[index] = s[index]! ^ s[index + 8]!;
}

function wordsOf(bytes: Uint8Array, offset: number, length: number, into: Uint32Array): void {
	into.fill(0);
	for (let index = 0; index < length; index += 1) {
		into[index >> 2] = into[index >> 2]! | (bytes[offset + index]! << ((index & 3) * 8));
	}
}

/** One 1 KiB chunk's state: chaining value, partial block and position. */
class ChunkState {
	cv = new Uint32Array(8);
	block = new Uint8Array(BLOCK_LEN);
	blockLen = 0;
	blocksCompressed = 0;
	counter = 0;
	#words = new Uint32Array(16);

	reset(counter: number) {
		this.cv.set(IV);
		this.blockLen = 0;
		this.blocksCompressed = 0;
		this.counter = counter;
	}

	get length(): number {
		return this.blocksCompressed * BLOCK_LEN + this.blockLen;
	}

	#startFlag(): number {
		return this.blocksCompressed === 0 ? CHUNK_START : 0;
	}

	update(input: Uint8Array, offset: number, length: number): number {
		let taken = 0;
		while (taken < length) {
			if (this.blockLen === BLOCK_LEN) {
				wordsOf(this.block, 0, BLOCK_LEN, this.#words);
				compress(this.cv, this.#words, this.counter, BLOCK_LEN, this.#startFlag(), this.cv);
				this.blocksCompressed += 1;
				this.blockLen = 0;
			}
			const want = Math.min(BLOCK_LEN - this.blockLen, length - taken);
			this.block.set(input.subarray(offset + taken, offset + taken + want), this.blockLen);
			this.blockLen += want;
			taken += want;
		}
		return taken;
	}

	/** The chunk's final node: input chaining value, block words, length and flags. */
	output(): Output {
		const words = new Uint32Array(16);
		wordsOf(this.block, 0, this.blockLen, words);
		return new Output(
			Uint32Array.from(this.cv),
			words,
			this.counter,
			this.blockLen,
			this.#startFlag() | CHUNK_END
		);
	}
}

class Output {
	constructor(
		readonly cv: Uint32Array,
		readonly block: Uint32Array,
		readonly counter: number,
		readonly blockLen: number,
		readonly flags: number
	) {}

	chainingValue(): Uint32Array {
		const out = new Uint32Array(8);
		compress(this.cv, this.block, this.counter, this.blockLen, this.flags, out);
		return out;
	}

	rootHex(): string {
		const out = new Uint32Array(8);
		compress(this.cv, this.block, 0, this.blockLen, this.flags | ROOT, out);
		let hex = '';
		for (const word of out) {
			for (let byte = 0; byte < 4; byte += 1) {
				hex += ((word >>> (byte * 8)) & 0xff).toString(16).padStart(2, '0');
			}
		}
		return hex;
	}
}

function parentOutput(left: Uint32Array, right: Uint32Array): Output {
	const block = new Uint32Array(16);
	block.set(left, 0);
	block.set(right, 8);
	return new Output(Uint32Array.from(IV), block, 0, BLOCK_LEN, PARENT);
}

export class Blake3 {
	#chunk = new ChunkState();
	#stack: Uint32Array[] = [];

	constructor() {
		this.#chunk.reset(0);
	}

	update(input: Uint8Array): this {
		let offset = 0;
		while (offset < input.length) {
			if (this.#chunk.length === CHUNK_LEN) {
				const cv = this.#chunk.output().chainingValue();
				const total = this.#chunk.counter + 1;
				this.#push(cv, total);
				this.#chunk.reset(total);
			}
			const want = Math.min(CHUNK_LEN - this.#chunk.length, input.length - offset);
			offset += this.#chunk.update(input, offset, want);
		}
		return this;
	}

	/** Merge completed subtrees: one per set bit of the chunk count. */
	#push(cv: Uint32Array, totalChunks: number) {
		let merged = cv;
		let total = totalChunks;
		while ((total & 1) === 0) {
			merged = parentOutput(this.#stack.pop()!, merged).chainingValue();
			total = Math.floor(total / 2);
		}
		this.#stack.push(merged);
	}

	/** The 32-byte digest as lowercase hex. The hasher stays usable for more input. */
	hex(): string {
		let output = this.#chunk.output();
		for (let index = this.#stack.length - 1; index >= 0; index -= 1) {
			output = parentOutput(this.#stack[index]!, output.chainingValue());
		}
		return output.rootHex();
	}
}

export function blake3Hex(bytes: Uint8Array): string {
	return new Blake3().update(bytes).hex();
}
