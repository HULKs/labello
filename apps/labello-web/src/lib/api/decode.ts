import type {
	DatasetProgress,
	AcquireOutcome,
	AnnotationAction,
	AnnotationBlockReason,
	AnnotationCommandOutcome,
	AnnotationDraft,
	AnnotationEditor,
	AuthOptions,
	BoxObjectItem,
	BuildIdentity,
	CapabilityManifest,
	EditorAnnotation,
	EditorBlock,
	EditorChange,
	EditorGeometry,
	EditorTemplate,
	TakeoverResult,
	WorkPass,
	WorkspaceItem,
	WorkspaceOutcome,
	WorkspaceTarget,
	WorkspaceToken,
	ClaimBlockReason,
	ConfirmationReceipt,
	DatasetRole,
	DatasetSummary,
	ErrorCode,
	ErrorEnvelope,
	ObjectSource,
	QueueChoices,
	SuggestionReason,
	PassUnavailableReason,
	WorkAvailability,
	PreviousReviewOutcome,
	ReviewSubmitter,
	SessionEvent,
	SessionInfo
} from './contract.js';

/** A response that does not match the generated contract. */
export class ContractMismatch extends Error {
	constructor(what: string) {
		super(`Response does not match the ${what} contract`);
		this.name = 'ContractMismatch';
	}
}

type Json = Record<string, unknown>;

function record(value: unknown, what: string): Json {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new ContractMismatch(what);
	}
	return value as Json;
}

function text(value: unknown, what: string): string {
	if (typeof value !== 'string') throw new ContractMismatch(what);
	return value;
}

function member<T extends string>(value: unknown, members: Record<T, true>, what: string): T {
	if (typeof value !== 'string' || !Object.hasOwn(members, value)) {
		throw new ContractMismatch(what);
	}
	return value as T;
}

// Records keyed by the generated unions: adding a member in Rust fails the
// TypeScript check until the client decides how to present it.
const blockReasons: Record<ClaimBlockReason, true> = {
	imbalanceLimit: true,
	reservationLimit: true,
	overviewLimit: true,
	preparationFailed: true,
	workflowDisabled: true,
	legacyPassRequiresMigration: true
};

const errorCodes: Record<ErrorCode, true> = {
	validation: true,
	sessionExpired: true,
	csrfFailure: true,
	methodNotAllowed: true,
	payloadTooLarge: true,
	archiveTooLarge: true,
	unsupportedFocusRule: true,
	staleInspectionCursor: true,
	staleInspectionSequence: true,
	busy: true,
	unauthenticated: true,
	forbidden: true,
	notFound: true,
	conflict: true,
	internalError: true
};

function textMap(value: unknown, what: string): Record<string, string> {
	const entries = Object.entries(record(value, what));
	return Object.fromEntries(entries.map(([key, entry]) => [key, text(entry, what)]));
}

function objectSource(value: unknown): ObjectSource {
	const source = record(value, 'object source');
	switch (source.kind) {
		case 'annotation':
			return { kind: 'annotation', annotationId: text(source.annotationId, 'object source') };
		case 'prelabel':
			return { kind: 'prelabel', suggestionId: text(source.suggestionId, 'object source') };
		case 'migration':
			return { kind: 'migration', objectGroupId: text(source.objectGroupId, 'object source') };
		default:
			throw new ContractMismatch('object source');
	}
}

export function decodeBoxObjectItem(value: unknown): BoxObjectItem {
	const item = record(value, 'box object item');
	return {
		assignmentId: text(item.assignmentId, 'box object item'),
		imageId: text(item.imageId, 'box object item'),
		taskId: text(item.taskId, 'box object item'),
		revision: text(item.revision, 'box object item'),
		source: objectSource(item.source)
	};
}

export function decodeAcquireOutcome(value: unknown): AcquireOutcome {
	const outcome = record(value, 'acquisition outcome');
	switch (outcome.outcome) {
		case 'claimed':
			return { outcome: 'claimed', ...decodeBoxObjectItem(outcome) };
		case 'empty':
			return { outcome: 'empty' };
		case 'retryLater':
			return { outcome: 'retryLater' };
		case 'blocked':
			return {
				outcome: 'blocked',
				reason: member(outcome.reason, blockReasons, 'blocked reason')
			};
		default:
			throw new ContractMismatch('acquisition outcome');
	}
}

export function decodeReceipt(value: unknown): ConfirmationReceipt {
	const receipt = record(value, 'confirmation receipt');
	return {
		eventId: text(receipt.eventId, 'confirmation receipt'),
		operationId: text(receipt.operationId, 'confirmation receipt')
	};
}

export function decodeErrorEnvelope(value: unknown): ErrorEnvelope {
	const envelope = record(value, 'error envelope');
	const fieldErrors = envelope.fieldErrors;
	if (!Array.isArray(fieldErrors)) throw new ContractMismatch('error envelope');
	return {
		code: member(envelope.code, errorCodes, 'error code'),
		message: text(envelope.message, 'error envelope'),
		requestId: text(envelope.requestId, 'error envelope'),
		fieldErrors: fieldErrors.map((entry) => {
			const field = record(entry, 'field error');
			return {
				path: text(field.path, 'field error'),
				code: text(field.code, 'field error'),
				params: textMap(field.params, 'field error')
			};
		})
	};
}

function flag(value: unknown, what: string): boolean {
	if (typeof value !== 'boolean') throw new ContractMismatch(what);
	return value;
}

function optionalText(value: unknown, what: string): string | null {
	if (value === null || value === undefined) return null;
	return text(value, what);
}

export function decodeAuthOptions(value: unknown): AuthOptions {
	const options = record(value, 'auth options');
	return {
		githubOauth: flag(options.githubOauth, 'auth options'),
		localAdminLogin: flag(options.localAdminLogin, 'auth options')
	};
}

/** The CSRF value stays in memory; nothing here logs or stores it. */
export function decodeSessionInfo(value: unknown): SessionInfo {
	const session = record(value, 'session');
	const account = record(session.account, 'session account');
	const csrfToken = text(session.csrfToken, 'session');
	if (!csrfToken) throw new ContractMismatch('session');
	return {
		account: {
			userId: text(account.userId, 'session account'),
			displayName: text(account.displayName, 'session account'),
			githubLogin: optionalText(account.githubLogin, 'session account'),
			githubUserId: optionalText(account.githubUserId, 'session account'),
			createdAt: text(account.createdAt, 'session account'),
			updatedAt: text(account.updatedAt, 'session account')
		},
		canCreateDatasets: flag(session.canCreateDatasets, 'session'),
		prelabelAvailable: flag(session.prelabelAvailable, 'session'),
		csrfToken
	};
}

const datasetRoles: Record<DatasetRole, true> = {
	annotator: true,
	reviewer: true,
	adjudicator: true,
	data_admin: true
};

export function decodeDatasets(value: unknown): DatasetSummary[] {
	if (!Array.isArray(value)) throw new ContractMismatch('dataset list');
	return value.map((entry) => {
		const dataset = record(entry, 'dataset summary');
		if (!Array.isArray(dataset.roles)) throw new ContractMismatch('dataset summary');
		const totalImages = dataset.totalImages;
		if (typeof totalImages !== 'number' || !Number.isSafeInteger(totalImages) || totalImages < 0) {
			throw new ContractMismatch('dataset summary');
		}
		return {
			datasetId: text(dataset.datasetId, 'dataset summary'),
			name: text(dataset.name, 'dataset summary'),
			roles: dataset.roles.map((role) => member(role, datasetRoles, 'dataset role')),
			totalImages
		};
	});
}

export function decodeBuildIdentity(value: unknown): BuildIdentity {
	const build = record(value, 'build identity');
	if (!('releaseTag' in build) || !('sourceCommit' in build)) {
		throw new ContractMismatch('build identity');
	}
	return {
		releaseTag: optionalText(build.releaseTag, 'build identity'),
		sourceCommit: optionalText(build.sourceCommit, 'build identity')
	};
}

// Every event kind the stream can carry. A new kind in Rust fails the
// TypeScript check here until the shell decides what it invalidates.
const sessionEventTypes: Record<SessionEvent['type'], true> = {
	resync: true,
	datasetChanged: true,
	datasetJobsChanged: true,
	jobProgress: true,
	importProgress: true,
	importsChanged: true,
	preferencesChanged: true,
	heartbeat: true
};

/**
 * Decode one stream frame. Only the type is checked strictly; kind-specific
 * payloads are read by their consumers, which decode their own fields.
 * Returns `undefined` for anything the contract does not describe.
 */
export function decodeSessionEvent(data: string): SessionEvent | undefined {
	let value: unknown;
	try {
		value = JSON.parse(data);
	} catch {
		return undefined;
	}
	if (typeof value !== 'object' || value === null) return undefined;
	const { type, datasetId } = value as Record<string, unknown>;
	if (typeof type !== 'string' || !Object.hasOwn(sessionEventTypes, type)) return undefined;
	if ((type === 'datasetChanged' || type === 'datasetJobsChanged') && typeof datasetId !== 'string')
		return undefined;
	return value as SessionEvent;
}

// Tab-scoped work. The editor parts this client renders are checked field by
// field; the review projection, pose template and suppressed list belong to
// the review and pose packages and are only checked for shape here.

const workPasses: Record<WorkPass, true> = { objects: true, overview: true };

const editorBlocks: Record<EditorBlock, true> = {
	displayRequired: true,
	ownedByAnotherWorkspace: true,
	migrationCommandRequired: true
};

const annotationActions: Record<AnnotationAction, true> = {
	createDiscovery: true,
	editDiscovery: true,
	removeDiscovery: true,
	revisitGuide: true,
	reconcileCompanion: true,
	resolveGuide: true,
	confirmSuggestion: true,
	confirmSuggestionDeletion: true,
	saveDraft: true,
	confirm: true,
	skip: true,
	previous: true,
	forward: true,
	leave: true
};

const annotationBlockReasons: Record<AnnotationBlockReason, true> = {
	independentReviewerRequired: true,
	noSubstantiveChanges: true,
	requiresUpgradedDataset: true,
	historyBoundary: true
};

function list<T>(value: unknown, what: string, decode: (entry: unknown) => T): T[] {
	if (!Array.isArray(value)) throw new ContractMismatch(what);
	return value.map(decode);
}

function finite(value: unknown, what: string): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) throw new ContractMismatch(what);
	return value;
}

function unit(value: unknown, what: string): number {
	const number = finite(value, what);
	if (number < 0 || number > 1) throw new ContractMismatch(what);
	return number;
}

function version(value: unknown, what: string): number {
	const number = finite(value, what);
	if (!Number.isInteger(number) || number < 1 || number > 0xffff_ffff) {
		throw new ContractMismatch(what);
	}
	return number;
}

/** A JavaScript-safe unsigned 64-bit integer carried as a decimal string. */
function decimal(value: unknown, what: string): string {
	const digits = text(value, what);
	if (!/^(0|[1-9][0-9]{0,19})$/.test(digits)) throw new ContractMismatch(what);
	return digits;
}

function optionalShape<T>(value: unknown, what: string): T | null {
	if (value === undefined || value === null) return null;
	return record(value, what) as T;
}

function decodeTemplate(value: unknown): EditorTemplate {
	const t = record(value, 'pose template');
	const names = (values: unknown) =>
		list(values, 'template slots', (v) => text(v, 'template slot'));
	return {
		revision: text(t.revision, 'template revision'),
		keypoints: names(t.keypoints),
		required: names(t.required),
		allowHidden: flag(t.allowHidden, 'template policy'),
		allowAbsent: flag(t.allowAbsent, 'template policy'),
		edges: list(t.edges, 'template edges', (e) => {
			if (!Array.isArray(e) || e.length !== 2) throw new ContractMismatch('template edge');
			return [text(e[0], 'edge slot'), text(e[1], 'edge slot')];
		})
	};
}

function decodeSlot(value: unknown): Extract<EditorGeometry, { kind: 'pose' }>['slots'][number] {
	const slot = record(value, 'pose slot');
	switch (slot.state) {
		case 'absent':
		case 'unanswered':
			return { state: slot.state };
		case 'positioned':
		case 'occluded':
			return { state: slot.state, x: unit(slot.x, 'pose slot'), y: unit(slot.y, 'pose slot') };
		default:
			throw new ContractMismatch('pose slot');
	}
}

export function decodeGeometry(value: unknown): EditorGeometry {
	const geometry = record(value, 'editor geometry');
	switch (geometry.kind) {
		case 'box':
			return {
				kind: 'box',
				x: finite(geometry.x, 'box geometry'),
				y: finite(geometry.y, 'box geometry'),
				width: finite(geometry.width, 'box geometry'),
				height: finite(geometry.height, 'box geometry')
			};
		case 'pose':
			return {
				kind: 'pose',
				templateRevision: text(geometry.templateRevision, 'pose geometry'),
				slots: list(geometry.slots, 'pose geometry', decodeSlot)
			};
		default:
			throw new ContractMismatch('editor geometry');
	}
}

function editorAnnotation(value: unknown): EditorAnnotation {
	const annotation = record(value, 'editor annotation');
	return {
		annotationId: text(annotation.annotationId, 'editor annotation'),
		classId: text(annotation.classId, 'editor annotation'),
		geometry: decodeGeometry(annotation.geometry),
		version: finite(annotation.version, 'editor annotation')
	};
}

function annotationDraft(value: unknown): AnnotationDraft | null {
	if (value === undefined || value === null) return null;
	const draft = record(value, 'annotation draft');
	switch (draft.kind) {
		case 'object':
			return { kind: 'object', geometry: decodeGeometry(draft.geometry) };
		case 'overview':
			return {
				kind: 'overview',
				changes: list(draft.changes, 'overview draft', (change) =>
					record(change, 'overview change')
				) as EditorChange[]
			};
		default:
			throw new ContractMismatch('annotation draft');
	}
}

function annotationEditor(value: unknown): AnnotationEditor | null {
	if (value === undefined || value === null) return null;
	const editor = record(value, 'annotation editor');
	const history = record(editor.history, 'history cursor');
	const preview = record(editor.preview, 'preview reference');
	const decoded: AnnotationEditor = {
		kindId: text(editor.kindId, 'annotation editor'),
		kindRevision: finite(editor.kindRevision, 'annotation editor'),
		annotations: list(editor.annotations, 'annotation editor', editorAnnotation),
		guidePoseIds:
			editor.guidePoseIds === undefined
				? []
				: list(editor.guidePoseIds, 'guide poses', (id) => text(id, 'guide pose ID')),
		companionGuides:
			editor.companionGuides === undefined
				? []
				: list(editor.companionGuides, 'companion guides', (entry) => {
						const guide = record(entry, 'companion guide');
						return {
							boxAnnotationId: text(guide.boxAnnotationId, 'companion box'),
							boxVersion: version(guide.boxVersion, 'companion box version'),
							skeletonAnnotationId: text(guide.skeletonAnnotationId, 'source pose'),
							skeletonVersion: version(guide.skeletonVersion, 'source pose version'),
							keypoints: list(guide.keypoints, 'source keypoints', (entry) => {
								const point = record(entry, 'source keypoint');
								return { name: text(point.name, 'source keypoint'), slot: decodeSlot(point.slot) };
							}),
							edges: list(guide.edges, 'source edges', (edge): [string, string] => {
								if (!Array.isArray(edge) || edge.length !== 2)
									throw new ContractMismatch('source edge');
								return [text(edge[0], 'source edge'), text(edge[1], 'source edge')];
							})
						};
					}),
		suggestions: list(editor.suggestions, 'annotation editor', (entry) => {
			const suggestion = record(entry, 'editor suggestion');
			return {
				suggestionId: text(suggestion.suggestionId, 'editor suggestion'),
				confidence: unit(suggestion.confidence, 'editor suggestion'),
				classId: text(suggestion.classId, 'editor suggestion'),
				geometry: decodeGeometry(suggestion.geometry)
			};
		}),
		suppressed: list(editor.suppressed, 'annotation editor', (entry) =>
			record(entry, 'suppressed annotation')
		) as AnnotationEditor['suppressed'],
		blocked: list(editor.blocked, 'annotation editor', (entry) =>
			member(entry, editorBlocks, 'editor block')
		),
		capabilities: list(editor.capabilities, 'annotation editor', (entry) =>
			member(entry, annotationActions, 'annotation action')
		),
		classIds: list(editor.classIds, 'annotation editor', (entry) => text(entry, 'class ID')),
		draft: annotationDraft(editor.draft),
		history: {
			previous: flag(history.previous, 'history cursor'),
			forward: flag(history.forward, 'history cursor')
		},
		preview: {
			datasetId: text(preview.datasetId, 'preview reference'),
			imageId: text(preview.imageId, 'preview reference')
		},
		template: editor.template == null ? null : decodeTemplate(editor.template),
		...(editor.historicalTemplates === undefined
			? {}
			: {
					historicalTemplates: list(
						editor.historicalTemplates,
						'historical pose templates',
						decodeTemplate
					)
				}),
		review: optionalShape(editor.review, 'review workspace'),
		guide: conversionGuide(editor.guide),
		conversion: imageConversion(editor.conversion)
	};
	validatePoseReferences(decoded);
	return decoded;
}

function validatePoseReferences(editor: AnnotationEditor): void {
	const layouts = new Map<string, number>();
	for (const t of [editor.template, ...(editor.historicalTemplates ?? [])]) {
		if (!t) continue;
		if (layouts.has(t.revision)) throw new ContractMismatch('duplicate pose template revision');
		layouts.set(t.revision, t.keypoints.length);
	}
	function check(g: EditorGeometry) {
		if (g.kind === 'pose' && layouts.get(g.templateRevision) !== g.slots.length)
			throw new ContractMismatch('captured pose template');
	}
	function change(c: EditorChange) {
		if (c.kind !== 'remove') check(c.geometry);
	}
	for (const a of editor.annotations) check(a.geometry);
	for (const s of editor.suggestions) check(s.geometry);
	for (const s of editor.suppressed) check(s.annotation.geometry);
	if (editor.draft?.kind === 'object') check(editor.draft.geometry);
	if (editor.draft?.kind === 'overview') editor.draft.changes.forEach(change);
	for (const c of editor.review?.changes ?? []) {
		if (c.kind === 'annotation') change(c.change);
		else if (c.replacement.kind === 'skeleton') check(c.replacement.geometry);
	}
	for (const a of editor.review?.proposal ?? []) check(a.geometry);
}

function imageConversion(value: unknown): AnnotationEditor['conversion'] {
	if (value == null) return null;
	const image = record(value, 'image conversion');
	return {
		guides: list(image.guides, 'canonical guides', (entry) => {
			const decoded = conversionGuide(entry);
			if (!decoded) throw new ContractMismatch('canonical guide');
			return decoded;
		}),
		discoveries: list(image.discoveries, 'conversion discoveries', (entry) => {
			const d = record(entry, 'discovery');
			return {
				annotationId: text(d.annotationId, 'discovery'),
				version: finite(d.version, 'pose version'),
				companion: member(
					d.companion,
					{ derived: true, independent: true, missing: true } as const,
					'companion'
				),
				boxAnnotationId: d.boxAnnotationId == null ? null : text(d.boxAnnotationId, 'companion ID'),
				boxVersion: d.boxVersion == null ? null : finite(d.boxVersion, 'box version'),
				derivedFromVersion:
					d.derivedFromVersion == null ? null : finite(d.derivedFromVersion, 'derived pose version')
			};
		}),
		companionReviews: list(image.companionReviews, 'companion reviews', (entry) => {
			const receipt = record(entry, 'review receipt');
			return {
				annotationId: text(receipt.annotationId, 'box ID'),
				version: finite(receipt.version, 'box version'),
				reviewerUserId: text(receipt.reviewerUserId, 'reviewer'),
				timestamp: text(receipt.timestamp, 'review time'),
				decision: member(
					receipt.decision,
					{ approved: true, rejected: true } as const,
					'review decision'
				),
				pass: member(
					receipt.pass,
					{ overview: true, objects: true, legacyWholeImage: true } as const,
					'review pass'
				)
			};
		}),
		overviewConfirmed: flag(image.overviewConfirmed, 'Overview confirmation')
	};
}

function conversionGuide(value: unknown): AnnotationEditor['guide'] {
	if (value === undefined || value === null) return null;
	const guide = record(value, 'conversion guide');
	const disposition = record(guide.disposition, 'conversion guide');
	return {
		annotation: editorAnnotation(guide.annotation),
		deleted: flag(guide.deleted, 'conversion guide'),
		disposition: {
			objectGroupId: text(disposition.objectGroupId, 'conversion guide'),
			version: finite(disposition.version, 'conversion guide'),
			status: record(disposition.status, 'conversion guide') as NonNullable<
				AnnotationEditor['guide']
			>['disposition']['status']
		},
		frozenGeometry: decodeGeometry(guide.frozenGeometry),
		frozenVersion: finite(guide.frozenVersion, 'conversion guide'),
		outputId: text(guide.outputId, 'conversion guide'),
		requiresReconciliation: flag(guide.requiresReconciliation, 'conversion guide')
	};
}

/** `POST /work/queue-choices`: ranked workflows, an optional switch and exhaustion (A1). */
const passReasons: Record<PassUnavailableReason, true> = {
	balanceLimit: true,
	reviewDisabled: true,
	emptyDataset: true,
	annotationFinished: true,
	nothingAwaitingReview: true,
	claimedByOthers: true,
	reviewRevision: true,
	importExcluded: true,
	reviewFinalized: true,
	workflowDisabled: true,
	objectsPending: true,
	preparationPending: true,
	preparationFailed: true,
	overviewLimit: true,
	noObjects: true,
	unavailable: true
};

/** A reason this client does not know yet still reads as unavailable. */
export function decodeWorkAvailability(value: unknown): WorkAvailability {
	const availability = record(value, 'work availability');
	return {
		passes: list(availability.passes, 'work availability', (entry) => {
			const pass = record(entry, 'pass availability');
			const available = flag(pass.available, 'pass availability');
			const reason =
				typeof pass.reason === 'string' && pass.reason in passReasons
					? (pass.reason as PassUnavailableReason)
					: 'unavailable';
			return {
				taskId: text(pass.taskId, 'pass availability'),
				pass: member(pass.pass, workPasses, 'work pass'),
				available,
				...(available ? {} : { reason }),
				history: flag(pass.history, 'pass availability')
			};
		})
	};
}

const suggestionReasons: Record<SuggestionReason, true> = {
	higherYield: true,
	lastWorkflow: true,
	completionPriority: true,
	available: true
};

export function decodeQueueChoices(value: unknown): QueueChoices {
	const choices = record(value, 'queue choices');
	const suggestionId =
		choices.suggestionId == null ? undefined : text(choices.suggestionId, 'queue suggestion');
	const suggestedTaskId =
		choices.suggestedTaskId == null ? null : text(choices.suggestedTaskId, 'queue choices');
	const suggestedPass =
		choices.suggestedPass == null ? null : member(choices.suggestedPass, workPasses, 'work pass');
	const workflows = list(choices.workflows, 'queue choices', (entry) => {
		const row = record(entry, 'workflow opportunity');
		const availableImages = version(row.availableImages, 'available images');
		const count = (value: unknown) => {
			const n = finite(value, 'workflow opportunity');
			if (!Number.isInteger(n) || n < 0 || n > availableImages)
				throw new ContractMismatch('workflow opportunity');
			return n;
		};
		return {
			taskId: text(row.taskId, 'workflow opportunity'),
			name: text(row.name, 'workflow opportunity'),
			leadingPass: member(row.leadingPass, workPasses, 'work pass'),
			availableImages,
			lastWorkflowImages: count(row.lastWorkflowImages),
			needsReviewNext: count(row.needsReviewNext),
			estimatedYield: finite(row.estimatedYield, 'workflow opportunity')
		};
	});
	if (
		(suggestionId !== undefined && (!suggestionId || choices.exhausted || !suggestedTaskId)) ||
		(suggestedTaskId === null) !== (suggestedPass === null) ||
		(suggestedTaskId !== null &&
			!workflows.some((row) => row.taskId === suggestedTaskId && row.leadingPass === suggestedPass))
	)
		throw new ContractMismatch('queue suggestion');
	const previous =
		choices.previousReview == null ? null : record(choices.previousReview, 'previous review');
	return {
		...(previous && {
			previousReview: {
				imageId: text(previous.imageId, 'previous review'),
				assignmentId: text(previous.assignmentId, 'previous review')
			}
		}),
		continueWithOtherWorkflows: flag(choices.continueWithOtherWorkflows, 'queue choices'),
		exhausted: flag(choices.exhausted, 'queue choices'),
		...(choices.suggestionReason != null && {
			suggestionReason: member(choices.suggestionReason, suggestionReasons, 'suggestion reason')
		}),
		...(suggestionId && { suggestionId }),
		suggestedTaskId,
		suggestedPass,
		workflows
	};
}

export function decodeWorkspaceToken(value: unknown): WorkspaceToken {
	return { workspaceToken: text(record(value, 'workspace').workspaceToken, 'workspace') };
}

export function decodeWorkspaceItem(value: unknown): WorkspaceItem {
	const item = record(value, 'workspace item');
	return {
		assignmentId: text(item.assignmentId, 'workspace item'),
		imageId: text(item.imageId, 'workspace item'),
		taskId: text(item.taskId, 'workspace item'),
		generation: decimal(item.generation, 'lease generation'),
		revision: text(item.revision, 'workspace item'),
		writable: flag(item.writable, 'workspace item'),
		variant: member(item.variant, workPasses, 'work pass'),
		source: item.source === undefined || item.source === null ? null : objectSource(item.source),
		editor: annotationEditor(item.editor)
	};
}

export function decodeWorkspaceOutcome(value: unknown): WorkspaceOutcome {
	const outcome = record(value, 'workspace outcome');
	switch (outcome.outcome) {
		case 'claimed':
			return { outcome: 'claimed', item: decodeWorkspaceItem(outcome.item) };
		case 'empty':
			return { outcome: 'empty' };
		case 'retryLater':
			return { outcome: 'retryLater' };
		case 'blocked':
			return { outcome: 'blocked', reason: member(outcome.reason, blockReasons, 'blocked reason') };
		default:
			throw new ContractMismatch('workspace outcome');
	}
}

export function decodeTakeover(value: unknown): TakeoverResult {
	const result = record(value, 'takeover');
	return {
		assignmentId: text(result.assignmentId, 'takeover'),
		generation: decimal(result.generation, 'lease generation')
	};
}

function decodeTarget(value: unknown): WorkspaceTarget {
	const target = record(value, 'workspace target');
	const item = record(target.item, 'workspace target');
	return {
		workspaceToken: text(target.workspaceToken, 'workspace target'),
		generation: decimal(target.generation, 'lease generation'),
		kind: member(target.kind, { annotation: true, review: true }, 'work kind'),
		item: {
			datasetId: text(item.datasetId, 'workspace target'),
			taskId: text(item.taskId, 'workspace target'),
			imageId: text(item.imageId, 'workspace target'),
			assignmentId: text(item.assignmentId, 'workspace target')
		}
	};
}

export function decodePreviousReview(value: unknown): PreviousReviewOutcome {
	const result = record(value, 'previous review response');
	if (result.outcome === 'blocked')
		return {
			outcome: 'blocked',
			reason: member(
				result.reason,
				{ historyBoundary: true, independentReviewerRequired: true },
				'review history boundary'
			)
		};
	if (result.outcome === 'navigated')
		return {
			outcome: 'navigated',
			receipt: decodeReceipt(result.receipt),
			target: decodeTarget(result.target)
		};
	throw new ContractMismatch('previous review response');
}

export function decodeReviewSubmitters(value: unknown, image: string): ReviewSubmitter[] {
	if (!Array.isArray(value)) throw new ContractMismatch('review submitters');
	const tasks = new Set<string>();
	return value.map((raw) => {
		const row = record(raw, 'review submitter');
		const taskId = text(row.taskId, 'submitter task');
		if (row.imageId !== image || tasks.has(taskId))
			throw new ContractMismatch('review submitter identity');
		tasks.add(taskId);
		return {
			imageId: image,
			taskId,
			userId: text(row.userId, 'submitter user'),
			githubLogin: row.githubLogin == null ? null : text(row.githubLogin, 'public login'),
			githubUserId: row.githubUserId == null ? null : text(row.githubUserId, 'public avatar')
		};
	});
}

export function decodeCommandOutcome(value: unknown): AnnotationCommandOutcome {
	const outcome = record(value, 'command outcome');
	switch (outcome.outcome) {
		case 'committed':
			return {
				outcome: 'committed',
				receipt: decodeReceipt(outcome.receipt),
				...(outcome.discoveryId == null
					? {}
					: { discoveryId: text(outcome.discoveryId, 'discovery ID') })
			};
		case 'confirmed':
			return {
				outcome: 'confirmed',
				receipt: decodeReceipt(outcome.receipt),
				next: decodeWorkspaceOutcome(outcome.next),
				...(outcome.displayed === undefined
					? {}
					: { displayed: flag(outcome.displayed, 'displayed') })
			};
		case 'navigated':
			return {
				outcome: 'navigated',
				receipt: decodeReceipt(outcome.receipt),
				target: decodeTarget(outcome.target)
			};
		case 'reviewed':
			return {
				outcome: 'reviewed',
				...(outcome.displayedNext == null
					? {}
					: { displayedNext: decodeWorkspaceItem(outcome.displayedNext) }),
				receipt: decodeReceipt(outcome.receipt),
				requiredNextPass:
					outcome.requiredNextPass === undefined || outcome.requiredNextPass === null
						? null
						: member(outcome.requiredNextPass, workPasses, 'work pass')
			};
		case 'blocked':
			return {
				outcome: 'blocked',
				reason: member(outcome.reason, annotationBlockReasons, 'command block reason')
			};
		default:
			throw new ContractMismatch('command outcome');
	}
}

/** Commands that answer 200 with an empty JSON body. */
export function decodeNothing(value: unknown): null {
	const empty =
		value === null ||
		value === undefined ||
		value === '' ||
		(typeof value === 'object' && Object.keys(value).length === 0);
	if (!empty) throw new ContractMismatch('empty');
	return null;
}

/**
 * `GET /capabilities`. The registry reads the kind keys and draft schemas; the
 * rest of each descriptor is passed through as the generated type.
 */
export function decodeCapabilities(value: unknown): CapabilityManifest {
	const manifest = record(value, 'capabilities');
	list(manifest.kinds, 'capabilities', (entry) => {
		const kind = record(entry, 'kind capability');
		const key = record(kind.key, 'kind capability');
		text(key.id, 'kind capability');
		finite(key.revision, 'kind capability');
		text(kind.displayName, 'kind capability');
		return kind;
	});
	return manifest as unknown as CapabilityManifest;
}

/** The progress read: only the status is checked here, the counts are drawn as numbers. */
export function decodeProgress(value: unknown): DatasetProgress {
	const progress = record(value, 'dataset progress');
	if (
		progress.status !== 'building' &&
		progress.status !== 'ready' &&
		progress.status !== 'unavailable'
	)
		throw new ContractMismatch('dataset progress');
	const sample = progress.status === 'ready' ? progress.sample : progress.previous;
	if (sample !== undefined && sample !== null) {
		const counts = record(sample, 'progress sample');
		for (const key of ['indexedImages', 'completeImages', 'outsideFullCoverage'])
			if (typeof counts[key] !== 'number') throw new ContractMismatch('progress sample');
		if (!Array.isArray(counts.remainingHistogram)) throw new ContractMismatch('progress sample');
	}
	return value as DatasetProgress;
}
