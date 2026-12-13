import { describe, expect, it } from 'vitest';
import type { ApiResult } from '#lib/api/client.js';
import type { ImportFileRegistration, RegisteredImportFile } from '#lib/api/contract.js';
import { readFolder, slugify, datasetIdProblem } from './folder.js';
import { inlineHasher } from './hashing.js';
import { blake3Hex } from './blake3.js';
import { chunkBytes, FolderUpload, type UploadRoutes } from './upload.svelte.js';

function file(path: string, size: number) {
	const bytes = new Uint8Array(size).map((_, index) => (index * 7 + path.length) % 256);
	return Object.assign(new Blob([bytes]), { webkitRelativePath: path });
}

const ok = <T>(value: T): ApiResult<T> => ({ ok: true, value });

/** A server stand-in that checks every chunk's offset, length and digest. */
function server(
	options: { limit?: string; stallAt?: number; known?: Record<string, number> } = {}
) {
	const files = new Map<string, { registration: ImportFileRegistration; accepted: number }>();
	const keys: string[] = [];
	const batches: number[] = [];
	const sizes: number[] = [];
	const routes: UploadRoutes = {
		capabilities: () =>
			Promise.resolve(
				ok({
					available: true,
					serverRoots: [],
					uploadChunkBytes: options.limit ?? String(chunkBytes)
				})
			),
		register: (_job, registrations, key) => {
			keys.push(key);
			batches.push(registrations.length);
			for (const registration of registrations) {
				files.set(registration.clientFileId, {
					registration,
					accepted: options.known?.[registration.relativePath] ?? 0
				});
			}
			return Promise.resolve(
				ok({
					files: registrations.map((registration) => ({
						clientFileId: registration.clientFileId,
						fileId: `id-${registration.clientFileId}`,
						byteSize: registration.byteSize,
						acceptedBytes: files.get(registration.clientFileId)!.accepted,
						complete: false
					}))
				})
			);
		},
		resume: (_job, registrations) =>
			Promise.resolve(
				ok(
					registrations.map((registration): RegisteredImportFile | null => {
						const accepted = options.known?.[registration.relativePath];
						if (accepted === undefined) return null;
						files.set(registration.clientFileId, { registration, accepted });
						return {
							clientFileId: registration.clientFileId,
							fileId: `id-${registration.clientFileId}`,
							byteSize: registration.byteSize,
							acceptedBytes: accepted,
							complete: accepted === registration.byteSize
						};
					})
				)
			),
		chunk: async (_job, fileId, chunk) => {
			const entry = files.get(fileId.replace('id-', ''))!;
			sizes.push(chunk.body.size);
			expect(chunk.offset).toBe(entry.accepted);
			expect(chunk.body.size).toBeLessThanOrEqual(chunkBytes);
			expect(chunk.digest).toBe(blake3Hex(new Uint8Array(await chunk.body.arrayBuffer())));
			if (options.stallAt !== undefined && chunk.offset >= options.stallAt) {
				return ok({ fileId, acceptedOffset: String(entry.accepted), complete: false });
			}
			entry.accepted += chunk.body.size;
			return ok({
				fileId,
				acceptedOffset: String(entry.accepted),
				complete: entry.accepted === entry.registration.byteSize
			});
		}
	};
	return { routes, files, keys, batches, sizes };
}

describe('readFolder', () => {
	it('strips the folder name, skips hidden files and counts what it found', () => {
		const folder = readFolder([
			file('set/data.yaml', 10),
			file('set/images/a.png', 5),
			file('set/labels/a.txt', 3),
			file('set/.DS_Store', 1),
			file('set/images/.cache/x.png', 1)
		]);
		expect(folder).toMatchObject({
			name: 'set',
			skippedHidden: 2,
			images: 1,
			labelFiles: 1,
			descriptors: 1,
			bytes: 18
		});
		expect(folder?.entries.map((entry) => entry.relativePath)).toEqual([
			'data.yaml',
			'images/a.png',
			'labels/a.txt'
		]);
	});

	it('suggests IDs and checks them by the server rule', () => {
		expect(slugify('German Open 2026 – Robots!')).toBe('german-open-2026-robots');
		expect(datasetIdProblem('german-open')).toBeNull();
		expect(datasetIdProblem('')).toBe('empty');
		expect(datasetIdProblem('a/b')).toBe('unsafe');
		expect(datasetIdProblem('..')).toBe('unsafe');
		expect(datasetIdProblem('x'.repeat(256))).toBe('tooLong');
	});
});

describe('FolderUpload', () => {
	it('uses the current server limit even on a resumed file', async () => {
		const entries = [{ clientFileId: 'a', relativePath: 'a.png', file: file('x/a.png', 10) }];
		const fake = server({ limit: '3', known: { 'a.png': 2 } });
		const upload = new FolderUpload('job', entries, fake.routes, inlineHasher);
		await upload.start();
		expect(upload.phase).toBe('done');
		expect(fake.sizes).toEqual([3, 3, 2]);
	});

	it('rejects unusable chunk limits before registering files', async () => {
		const fake = server({ limit: '0' });
		const upload = new FolderUpload(
			'job',
			[{ clientFileId: 'a', relativePath: 'a.png', file: file('x/a.png', 10) }],
			fake.routes,
			inlineHasher
		);
		await upload.start();
		expect(upload.problem).toBe('rejected');
		expect(fake.batches).toEqual([]);
	});

	it('offers one representative per image folder including names inherited by plain objects', async () => {
		const folder = readFolder([
			file('set/constructor/a.png', 1),
			file('set/constructor/b.png', 1),
			file('set/toString/a.png', 1)
		])!;
		const upload = new FolderUpload('job', folder.entries, server().routes, inlineHasher);
		await upload.start();
		expect(upload.sources.map((source) => source.path)).toEqual([
			'constructor/a.png',
			'toString/a.png'
		]);
	});

	it('registers in batches of 256 with full-file digests and uploads bounded chunks', async () => {
		const entries = Array.from({ length: 300 }, (_, index) => ({
			clientFileId: `c${index}`,
			relativePath: `images/${index}.png`,
			file: file(`x/images/${index}.png`, 3)
		}));
		entries.push({
			clientFileId: 'big',
			relativePath: 'big.bin',
			file: file('x/big.bin', chunkBytes + 5)
		});
		const fake = server();
		const upload = new FolderUpload('job', entries, fake.routes, inlineHasher);
		await upload.start();
		expect(upload.phase).toBe('done');
		expect(fake.batches).toEqual([256, 45]);
		expect(new Set(fake.keys).size).toBe(2);
		expect(upload.uploadedBytes).toBe(upload.totalBytes);
		expect(fake.files.get('big')?.registration.blake3).toBe(
			blake3Hex(new Uint8Array(await entries.at(-1)!.file.arrayBuffer()))
		);
	});

	it('fails visibly when a chunk makes no progress', async () => {
		const entries = [{ clientFileId: 'a', relativePath: 'a.bin', file: file('x/a.bin', 10) }];
		const fake = server({ stallAt: 0 });
		const upload = new FolderUpload('job', entries, fake.routes, inlineHasher);
		await upload.start();
		expect(upload.phase).toBe('failed');
		expect(upload.problem).toBe('noProgress');
	});

	it('resumes a reselected folder from the recorded offsets', async () => {
		const entries = [
			{ clientFileId: 'a', relativePath: 'a.bin', file: file('x/a.bin', 10) },
			{ clientFileId: 'b', relativePath: 'b.bin', file: file('x/b.bin', 10) }
		];
		const fake = server({ known: { 'a.bin': 10 } });
		const manifests: string[] = [];
		const start = async (
			chosen: typeof entries,
			manifest: string | null | undefined,
			routes = fake.routes
		) => {
			const upload = new FolderUpload('job', chosen, routes, inlineHasher, undefined, {
				known: () => manifest,
				remember: (value) => manifests.push(value)
			});
			await upload.start();
			return upload;
		};
		await start(entries, null, server().routes);
		const upload = await start(entries, manifests[0]);
		expect(upload.phase).toBe('done');
		// Only the unknown file was registered again.
		expect(fake.batches).toEqual([1]);
		expect(upload.uploadedBytes).toBe(20);

		// A file removed, changed or of unknown history never joins the registered ones.
		const changed = [entries[0]!, { ...entries[1]!, file: file('x/other.bin', 10) }];
		for (const [chosen, manifest] of [
			[entries.slice(0, 1), manifests[0]],
			[changed, manifests[0]],
			[entries, undefined]
		] as const) {
			const fresh = server();
			expect((await start([...chosen], manifest, fresh.routes)).problem).toBe(
				manifest ? 'changed' : 'unknownSource'
			);
			expect(fresh.batches).toEqual([]);
		}
	});

	it('finishes an empty file with an empty chunk', async () => {
		const entries = [
			{ clientFileId: 'a', relativePath: 'a.txt', file: file('x/a.txt', 4) },
			{ clientFileId: 'b', relativePath: 'b.txt', file: file('x/b.txt', 0) }
		];
		const fake = server();
		const upload = new FolderUpload('job', entries, fake.routes, inlineHasher);
		await upload.start();
		expect(upload.phase).toBe('done');
		expect(fake.sizes).toEqual([4, 0]);
	});

	it('retries a lost answer with the same idempotency key', async () => {
		const entries = [{ clientFileId: 'a', relativePath: 'a.bin', file: file('x/a.bin', 10) }];
		const fake = server();
		const chunkKeys: string[] = [];
		let lost = false;
		const routes: UploadRoutes = {
			...fake.routes,
			chunk: (job, fileId, chunk) => {
				chunkKeys.push(chunk.key);
				if (!lost) {
					lost = true;
					return Promise.resolve({ ok: false, failure: { kind: 'unreachable' } });
				}
				return fake.routes.chunk(job, fileId, chunk);
			}
		};
		const upload = new FolderUpload('job', entries, routes, inlineHasher);
		await upload.start();
		expect(upload.phase).toBe('done');
		expect(chunkKeys).toHaveLength(2);
		expect(chunkKeys[0]).toBe(chunkKeys[1]);
	});
});
