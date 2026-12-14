import { execFileSync, spawn } from 'node:child_process';
import { existsSync, openSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { cocoFolder, yoloFolder } from '../folders';
import { liveApiPort, liveWebPort } from './ports';
import { discoveryDataset, takeoverDataset, seedUpgradeable, upgrade } from './upgraded';

const repositoryRoot = resolve(import.meta.dirname, '../../../..');

/**
 * Starts a labello-server on a fresh, disposable datasets root and returns
 * the teardown. New datasets are v3, so one is seeded and upgraded to v4 with
 * the operator tools before the journeys run. Build both first with
 * `cargo build --locked -p labello-server` and
 * `cargo build --locked -p labello-storage --bins`, or point
 * LABELLO_SERVER_BIN at another build with the tools beside it.
 */
export default async function startLabelloServer(): Promise<() => Promise<void>> {
	const binary = resolve(
		process.env.LABELLO_SERVER_BIN ?? join(repositoryRoot, 'target/debug/labello-server')
	);
	if (!existsSync(binary)) {
		throw new Error(
			`labello-server not found at ${binary}. Run \`cargo build --locked -p labello-server\` from the repository root or set LABELLO_SERVER_BIN.`
		);
	}
	const root = await mkdtemp(join(tmpdir(), 'labello-web-e2e-'));
	process.env.LABELLO_E2E_FIXTURE_DATASETS = join(root, 'datasets');
	yoloFolder(join(root, 'imports'), 'training');
	cocoFolder(join(root, 'imports'));
	const models = join(root, 'models');
	const predictions = process.env.LABELLO_E2E_PREDICTIONS === '1';
	if (predictions) {
		await mkdir(models);
		// Static ONNX detector fixture. Its float [1,3,32,32] input and constant
		// zero [1,5,1] output produce one indexed result with no suggestions.
		await writeFile(
			join(models, 'ball.onnx'),
			Buffer.from(
				'CAg6bBIEYmFsbColCAEIBQgBEAFCBWJveGVzShQAAAAAAAAAAAAAAAAAAAAAAAAAAFogCgZpbWFnZXMSFgoUCAESEAoCCAEKAggDCgIIIAoCCCBiGwoFYm94ZXMSEgoQCAESDAoCCAEKAggFCgIIAUICEA0=',
				'base64'
			)
		);
	}
	const config = join(root, 'labello.server.toml');
	// Loopback-only development login on a throwaway root: no credentials involved.
	await writeFile(
		config,
		[
			`bind = "127.0.0.1:${liveApiPort}"`,
			`datasetsRoot = ${JSON.stringify(join(root, 'datasets'))}`,
			'bootstrapAdmins = ["admin"]',
			`browserOrigins = ["http://127.0.0.1:${liveWebPort}"]`,
			'sessionCookieSecure = false',
			'',
			'[developmentAuth]',
			'localAdminLogin = true',
			'',
			...(predictions ? ['[prelabel]', `modelsRoot = ${JSON.stringify(models)}`, ''] : []),
			'[previews]',
			`cacheRoot = ${JSON.stringify(join(root, 'previews'))}`,
			'',
			// Grant access only to the fixture under this disposable root.
			'[import]',
			'enabled = true',

			'retainRawSource = false',
			'failedRetentionHours = 24',
			'successfulMetadataRetentionDays = 30',
			'[[import.serverRoots]]',
			'id = "fixtures"',
			`path = ${JSON.stringify(join(root, 'imports'))}`,
			'allowedOwners = ["admin"]',
			''
		].join('\n')
	);
	const log = openSync(join(root, 'server.log'), 'a');
	async function start(executable: string): Promise<() => Promise<void>> {
		const server = spawn(executable, [], {
			cwd: root,
			env: { ...process.env, LABELLO_CONFIG: config, LABELLO_LOG_FORMAT: 'text' },
			stdio: ['ignore', log, log]
		});
		let exited = false;
		server.once('exit', () => (exited = true));
		const health = `http://127.0.0.1:${liveApiPort}/health`;
		const deadline = Date.now() + 60_000;
		for (;;) {
			if (exited) throw new Error(`labello-server exited during startup; see ${root}/server.log`);
			try {
				if ((await fetch(health)).ok) break;
			} catch {
				// Not listening yet.
			}
			if (Date.now() > deadline) {
				server.kill();
				throw new Error(`labello-server did not become healthy; see ${root}/server.log`);
			}
			await new Promise((done) => setTimeout(done, 200));
		}
		return async () => {
			if (exited) return;
			const stopped = new Promise((done) => server.once('exit', done));
			server.kill('SIGTERM');
			await stopped;
		};
	}

	const frozen = execFileSync(join(repositoryRoot, 'scripts/frozen-reader.sh'), {
		cwd: repositoryRoot,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'inherit']
	}).trim();
	process.env.LABELLO_E2E_BASELINE_CAPTURE ??= join(frozen, 'labello-replay-capture');
	let stop = await start(join(frozen, 'labello-server'));
	try {
		await seedUpgradeable();
		await seedUpgradeable(discoveryDataset);
		await seedUpgradeable(takeoverDataset);
	} finally {
		await stop();
	}
	await upgrade(dirname(binary), join(root, 'datasets'), root);
	await upgrade(dirname(binary), join(root, 'datasets'), root, discoveryDataset);
	stop = await start(binary);

	return async () => {
		await stop();
		if (!process.env.LABELLO_E2E_KEEP_ROOT) await rm(root, { recursive: true, force: true });
	};
}
