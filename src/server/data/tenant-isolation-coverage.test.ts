import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * WP3 — coverage guard for tenant isolation.
 *
 * Every named export of every `src/server/data/*.ts` module, plus the two
 * server repository modules that issue queries themselves
 * (`src/server/invoice-repository.ts`, `src/server/public-invoice-repository.ts`),
 * must be classified here with the mechanism that prevents cross-tenant
 * access:
 *
 * - `app-scoped`: the query carries a workspace/owner filter resolved from
 *   the verified session. Proven by `tenant-isolation.test.ts` against the
 *   no-RLS fake.
 * - `rls-only`: the query has no app-layer tenant filter by design and is
 *   protected by Postgres RLS alone. Proven by
 *   `tenant-isolation.live.test.ts` (A10_LIVE=1) and by the RLS policy
 *   migrations.
 * - `public-token`: keyed by a public share/payment token (or by an invoice
 *   the server resolved from one), intentionally unauthenticated but
 *   token-scoped. Proven by the functional suite's token probes plus the
 *   route tests under `src/routes/api`.
 * - `pure`: pure computation or formatting with no database access.
 * - `server-admin`: server-only admin/webhook machinery (audit transport,
 *   Bachs webhook confirmation, token encryption helpers). Never reachable
 *   from a tenant-supplied workspace id; identity comes from the webhook
 *   signature or the verified server context.
 * - `session`: identity/session plumbing whose tenancy behavior is covered
 *   by the auth layer tests, not the data-layer probes.
 * - `test-only`: reachable only when the dev fixtures flag is enabled; never
 *   mounted in production builds.
 *
 * A new export without a classification fails this suite, forcing the
 * author to state (and test) its isolation story. The scan is
 * form-independent: declaration exports (`export function/const/class`,
 * including indented ones), named list exports (`export { a, b as c }`,
 * single-line or multiline, with or without a `from` clause), and namespace
 * re-exports (`export * as ns from`) all resolve to a name that must be
 * classified. Any export shape the scanner cannot resolve to a name — bare
 * `export * from`, `export default`, destructuring exports, or anything
 * else unrecognized — fails outright, so a new export form cannot evade the
 * guard. `export type` / `export interface` declarations are the deliberate
 * exception: they are erased at runtime, carry no query surface, and are
 * caught by `pnpm typecheck`.
 */

type Classification =
	| "app-scoped"
	| "rls-only"
	| "public-token"
	| "pure"
	| "server-admin"
	| "session"
	| "test-only";

const CLASSIFICATIONS: Record<string, Classification> = {
	// audit-client.ts
	recordInvoiceAudit: "server-admin",
	// onboarding.ts — server-owned per-user onboarding state. Callers pass a
	// service-role client and a session-derived user id (never the body).
	readUserOnboarding: "server-admin",
	markUserOnboarding: "server-admin",
	// audit.ts
	INVOICE_AUDIT_ACTIONS: "pure",
	// M6a pipeline actions reuse the ONE audit service; pure constant lists.
	PIPELINE_AUDIT_ACTIONS: "pure",
	AUDIT_ACTIONS: "pure",
	sanitizeAuditPayload: "pure",
	buildInvoiceAuditRow: "pure",
	// audit.ts recordInvoiceAudit dedupes with audit-client above
	// client-intelligence.ts
	buildClientIntelligence: "pure",
	buildCustomerStatement: "pure",
	// clients.ts
	listClients: "app-scoped",
	getClientById: "app-scoped",
	getClientIntelligence: "app-scoped",
	getCustomerStatement: "app-scoped",
	createClient: "app-scoped",
	updateClient: "app-scoped",
	archiveClient: "app-scoped",
	removeClient: "app-scoped",
	toggleClientFavorite: "app-scoped",
	importClientsCsv: "app-scoped",
	CLIENT_BUYER_REJECTION_PREFIX: "pure",
	buildClientBuyerColumns: "pure",
	// compliance-dashboard.ts
	buildComplianceDashboardReport: "pure",
	// compliance-export.ts
	buildInvoiceExportContent: "pure",
	// Pure serializer over already-loaded export rows (no client access); the
	// xlsx projection is a base64 workbook string of the same rows.
	buildInvoiceExportArtifact: "pure",
	// Pure per-row total derivation over an already-loaded export row; no reads.
	invoiceTotalForExportRow: "pure",
	// Typed per-line projection of the same accountant rows; no reads.
	canonicalAccountingLines: "pure",
	// QuickBooks CSV projection of already-loaded export rows; warnings and
	// limits only, no reads.
	buildQboInvoicesExport: "pure",
	// Zoho Books CSV projection of already-loaded export rows; warnings and a
	// byte guard only, no reads.
	buildZohoInvoicesExport: "pure",
	// einvoice-validation.ts — caller session selects active workspace, then
	// invoice and customer reads both carry that workspace filter.
	validateWorkspaceInvoice: "app-scoped",
	loadWorkspaceInvoiceSubmissionSnapshot: "app-scoped",
	// Pure shape predicate over an already-loaded snapshot; performs no reads.
	hasStoredComplianceSnapshot: "pure",
	// expenses.ts — WP-C. list/create/update/void/totals resolve the caller's
	// active workspace and filter by it; writes additionally gate on the
	// owner|member role in application code (the no-RLS fake has no policies).
	listExpenses: "app-scoped",
	createExpense: "app-scoped",
	updateExpense: "app-scoped",
	voidExpense: "app-scoped",
	getExpenseTotals: "app-scoped",
	// Pure aggregation over already-loaded expense rows; no query surface.
	buildExpenseTotals: "pure",
	// Global reference lookup: no tenant column exists, RLS grants SELECT to
	// authenticated and no write path is exposed.
	listExpenseCategories: "rls-only",
	// pipeline.ts — M6a. Every query resolves the caller's active workspace and
	// filters by it; writes additionally gate on the owner|member role in
	// application code, and conversion delegates to the app-scoped createDraft
	// quote path (same workspace resolution). No email and no money math.
	getPipelineBoard: "app-scoped",
	PIPELINE_BOARD_STAGE_LIMIT: "pure",
	createOpportunity: "app-scoped",
	updateOpportunity: "app-scoped",
	moveOpportunityStage: "app-scoped",
	archiveOpportunity: "app-scoped",
	convertOpportunityToProforma: "app-scoped",
	// einvoice-provider-credentials.ts — derives active workspace with the
	// verified user client, then scopes service-role ciphertext access by it.
	saveEInvoiceProviderCredentials: "server-admin",
	createWorkspaceProviderAdapter: "server-admin",
	// einvoice-submissions.ts — active-workspace membership is verified with the user client, every admin mutation is workspace-filtered.
	submissionBackoffMs: "pure",
	getInvoiceSubmissionGuidance: "server-admin",
	queueInvoiceSubmission: "server-admin",
	dispatchDueInvoiceSubmissions: "server-admin",
	// compliance.ts
	getWorkspaceSettings: "app-scoped",
	SUPPLIER_PROFILE_REJECTION_PREFIX: "pure",
	buildSupplierProfileUpdate: "pure",
	upsertWorkspaceSettings: "app-scoped",
	listTaxProfiles: "app-scoped",
	saveTaxProfile: "app-scoped",
	listExportHistory: "app-scoped",
	getComplianceDashboard: "app-scoped",
	createInvoiceExport: "app-scoped",
	retryInvoiceExport: "app-scoped",
	// integrations.ts
	listConnections: "app-scoped",
	getConnectionSecret: "app-scoped",
	updateConnectionTokens: "app-scoped",
	upsertConnection: "app-scoped",
	disconnect: "app-scoped",
	listSyncJobs: "rls-only",
	listLogs: "rls-only",
	recordSyncJobResult: "app-scoped",
	retrySyncJob: "rls-only",
	updateInvoiceSyncState: "app-scoped",
	// invoice-numbering.ts (WP8/C1 — the ONE number authority)
	isInvoiceIssued: "pure",
	sequenceFromInvoiceNumber: "pure",
	invoiceNumberForSequence: "pure",
	resolveInvoiceNumberPrefix: "pure",
	candidateInvoiceNumber: "pure",
	// reads workspaces/invoices by a workspace id every caller first resolved
	// through resolveActiveWorkspaceId; the collision check is eq-filtered
	planInvoiceNumber: "app-scoped",
	assertInvoiceNumberAvailable: "app-scoped",
	// scope is enforced inside allocate_invoice_number / has_issued_invoice
	// from the caller's own JWT (app.is_workspace_member), never a passed flag
	reserveInvoiceNumber: "app-scoped",
	commitInvoiceNumber: "app-scoped",
	workspaceNumberingLocked: "app-scoped",
	assertSequenceCounterChangeAllowed: "app-scoped",
	// invoice-balance.ts (WS3) — pure projection over an already-loaded invoice:
	// derived status, net payable, collectible balance and overdue rule. No
	// client, no query, no session.
	COLLECTIBLE_STATUSES: "pure",
	isCollectibleStatus: "pure",
	isCollectibleDocument: "pure",
	isCollectibleInvoice: "pure",
	invoiceNetPayable: "pure",
	deliveredAtForInvoice: "pure",
	deriveInvoiceStatus: "pure",
	collectibleBalance: "pure",
	isOverdueInvoice: "pure",
	// invoices.ts
	INVOICE_LIST_PAGE_SIZE: "pure",
	getDerivedInvoiceStatus: "pure",
	assertInvoiceInput: "pure",
	rowToInvoiceDoc: "pure",
	mapInvoice: "pure",
	mapPublicInvoice: "pure",
	isPublicInvoiceAvailable: "pure",
	parseFutureSchedule: "pure",
	paginateInvoiceRows: "pure",
	buildInvoicePaymentScore: "pure",
	buildInvoiceListSummary: "pure",
	buildInvoiceNgnLens: "pure",
	list: "app-scoped",
	listPage: "app-scoped",
	listSummary: "app-scoped",
	listWithSummary: "app-scoped",
	getById: "app-scoped",
	// workspace-filtered (resolveActiveWorkspaceId) despite the token handle
	getByToken: "app-scoped",
	getPublicByToken: "public-token",
	getTemplateDefaults: "app-scoped",
	getInvoiceLifecycle: "app-scoped",
	createDraft: "app-scoped",
	autosaveDraft: "app-scoped",
	save: "app-scoped",
	saveDraftSettings: "app-scoped",
	saveTemplateDefaults: "app-scoped",
	updateStatus: "app-scoped",
	// M3: the correction RPC and the version listing both resolve the caller's
	// active workspace with the user-scoped client; the RPC re-checks
	// membership from the JWT, and the listing is workspace-filtered on top of
	// the `invoice_versions` member RLS policy.
	correctInvoice: "app-scoped",
	listInvoiceVersions: "app-scoped",
	// B2 leave-Draft gates: workspace id resolved from the verified session,
	// customer lookup scoped to that workspace (resolveActiveWorkspaceId)
	assertCustomerForIssueTransition: "app-scoped",
	assertSendCustomerGate: "app-scoped",
	cancelSchedule: "app-scoped",
	reschedule: "app-scoped",
	remove: "app-scoped",
	previewBulkCleanup: "app-scoped",
	bulkDeleteOrArchive: "app-scoped",
	renumberInvoices: "app-scoped",
	deleteEmptyDrafts: "app-scoped",
	duplicate: "app-scoped",
	convertProformaToInvoice: "app-scoped",
	// WP-D: pure accept predicate over an already-loaded quote.
	quoteAcceptanceIssue: "pure",
	// WP-D: public accept path. The workspace id is resolved from the bearer
	// token by public-invoice-repository before this is called; every read and
	// write below is filtered by that workspace id (defense in depth on top of
	// the token-scoped read).
	convertQuoteToInvoice: "public-token",
	importCsv: "app-scoped",
	markInvoiceSent: "app-scoped",
	recordDeliveryEvent: "app-scoped",
	// M2-2: mints the public token at first delivery. Callers pass the
	// workspace id derived from the verified session (or the scheduled row),
	// and every read/write is filtered by it; the service-role scheduled path
	// keeps that same scoping.
	mintInvoiceToken: "app-scoped",
	// H-1: captures the exchange-rate columns before an issuing write; pure
	// (no tenant read — the provider call is keyed only by currency).
	captureIssueRateColumnsForWrite: "pure",
	// nigeria.ts
	NIGERIA_AUTHORITY_LABEL: "pure",
	NIGERIA_TAX_RULE_SET_VERSION: "pure",
	NIGERIA_FOREIGN_CURRENCY_WARNING: "pure",
	RESEND_FREE_TIER_DAILY_LIMIT: "pure",
	NIGERIA_TAX_RULE_SETS: "pure",
	getNigeriaRuleSet: "pure",
	resolveNigeriaRuleSetId: "pure",
	resolveNigeriaRuleSet: "pure",
	isKnownNigeriaRuleSetVersion: "pure",
	classifyNigeriaRuleSetVersion: "pure",
	normalizeRuleSetVersionForWrite: "pure",
	NIGERIA_VAT_RATE: "pure",
	defaultTaxTreatmentForSellerTaxStatus: "pure",
	defaultWithholdingSelection: "pure",
	resolveWithholdingRate: "pure",
	withholdingLabelForCategory: "pure",
	legacyWithholdingSelectionFromPreset: "pure",
	legacyPresetFromWithholding: "pure",
	assertValidTin: "pure",
	assertValidRcNumber: "pure",
	normalizeNigeriaPhone: "pure",
	formatInvoiceNumber: "pure",
	// payments.ts
	getPaymentCapabilities: "pure",
	roundMoney: "pure",
	invoiceAmount: "pure",
	derivedPaymentStatus: "pure",
	// pure computation over an invoice state object; no query at all
	getInvoicePaymentSnapshot: "pure",
	payableInvoiceIssue: "pure",
	applyPaymentToSnapshot: "pure",
	canReuseCollectionSession: "pure",
	collectionAmountForInvoice: "pure",
	recordPayment: "app-scoped",
	listInvoicePayments: "app-scoped",
	invoiceByToken: "public-token",
	getPublicPaymentContext: "public-token",
	// only caller is public-invoice-repository, which resolves the invoice
	// from a bearer token through the service-role RPC first
	getPublicPaymentContextForInvoice: "public-token",
	listPublicInvoicePayments: "public-token",
	listPublicInvoicePaymentsForInvoice: "public-token",
	rawRowToInvoiceState: "pure",
	// payment-claims.ts — WP-A. list/confirm/reject take the USER-scoped
	// client: reads are workspace-scoped by RLS, and confirm/reject first
	// resolve the claim (and recordPayment resolves the active workspace) from
	// the verified session. insertPaymentClaim takes the service-role client,
	// but its workspace/invoice ids are derived by the caller from the bearer
	// token, never from the request body.
	listPaymentClaims: "app-scoped",
	confirmPaymentClaim: "app-scoped",
	rejectPaymentClaim: "app-scoped",
	insertPaymentClaim: "public-token",
	// money.ts — pure integer minor-unit conversion, no query surface
	nairaToKobo: "pure",
	koboToNaira: "pure",
	// product-intelligence.ts
	buildProductIntelligence: "pure",
	buildProductSuggestions: "pure",
	// products.ts
	listProducts: "app-scoped",
	getProductById: "app-scoped",
	searchProducts: "app-scoped",
	getProductAnalytics: "app-scoped",
	createProduct: "app-scoped",
	updateProduct: "app-scoped",
	archiveProduct: "app-scoped",
	duplicateProduct: "app-scoped",
	// recurring.ts
	listSchedules: "app-scoped",
	createSchedule: "app-scoped",
	updateSchedule: "app-scoped",
	deleteSchedule: "app-scoped",
	setScheduleStatus: "app-scoped",
	// resolves the caller's active workspace, then filters runs by it
	listRecurringRuns: "app-scoped",
	// reminders.ts
	defaultRule: "pure",
	// currentRule() filters reminder_rules by owner_id. With the user-scoped
	// client that matches RLS; with the service-role scheduler client the
	// app-layer filter is the only gate, so these are app-scoped.
	getReminderSettings: "app-scoped",
	saveReminderSettings: "app-scoped",
	getCollectionOverview: "app-scoped",
	getInvoiceTimeline: "app-scoped",
	pauseInvoiceReminders: "app-scoped",
	resumeInvoiceReminders: "app-scoped",
	markManualException: "app-scoped",
	queueReminderEvent: "app-scoped",
	markReminderEventStatus: "rls-only",
	// resolves the caller's active workspace, then filters invoices by it
	runReminderBatch: "app-scoped",
	// filters reminder_runs by owner_id (the scheduler writes owner_id too)
	listReminderRuns: "app-scoped",
	// pure projection of an already-loaded invoice's buyer email; no reads
	buyerEmailForInvoice: "pure",
	// reminders-send-queue.ts — resolves the caller's active workspace and
	// filters events by owner_id. The daily Resend cap is account-wide, so the
	// count deliberately reads cross-tenant on the service-role client
	// (countAccountEmailsSentToday); the listing and every write stay on the
	// caller's client. Server-only module (not browser-reachable).
	sendQueuedEmails: "app-scoped",
	// reports.ts
	getRevenueCashFlow: "app-scoped",
	// revenue-reporting.ts
	buildRevenueCashFlowReport: "pure",
	// token-encryption.ts
	encryptToken: "server-admin",
	decryptToken: "server-admin",
	isEncryptedToken: "pure",
	encryptSensitiveFields: "server-admin",
	decryptSensitiveFields: "server-admin",
	// workspaces.ts
	normalizeWorkspaceName: "pure",
	// entitlements.ts — browser-safe own-row read. RLS is the boundary
	// (`owner_id = app.current_user_id()`); the `.eq` only narrows the query.
	rowToEntitlement: "pure",
	getMyEntitlement: "rls-only",
	// H1: reads the `owner_id` entitlement row by id. Under RLS a member cannot
	// read the workspace owner's row (fails closed); the server-only conversion
	// path passes the service-role client it already holds.
	ownerHasCapability: "rls-only",
	// entitlement-grants.ts — service-role RPC called only by the Bachs webhook.
	grantPaidEntitlement: "server-admin",
	getInvoiceWorkspaceSettings: "app-scoped",
	resolveActiveWorkspaceId: "session",
	// The workspace's owner account, keyed by an already-resolved workspace id.
	resolveWorkspaceOwnerId: "app-scoped",
	listWorkspaces: "app-scoped",
	setActiveWorkspace: "session",
	// workspace-members.ts (WP-E) — server-only invite directory. The listing
	// joins better_auth."user" for the email (PostgREST cannot reach that
	// schema), and the insert runs on the service-role client because RLS only
	// admits a user's OWN membership. Every caller passes a workspace id
	// resolved from the verified session, never from the request body.
	findUserIdByEmail: "server-admin",
	listWorkspaceMembers: "server-admin",
	addWorkspaceMember: "server-admin",
	// invoice-repository.ts (src/server — third query surface)
	// identity client is minted from the verified request session
	getInvoiceUserContext: "session",
	// thin wrapper over data/invoices.getById(sessionClient, sessionUser, id)
	getAuthenticatedInvoiceById: "app-scoped",
	// thin wrapper over data/invoices.recordDeliveryEvent(sessionClient,
	// sessionUser, …); the scoping inside the wrapper target is probed by
	// tenant-isolation.test.ts, the route consumes this seam
	// (src/routes/api/-tenant-isolation.test.ts)
	recordInvoiceDeliveryEvent: "app-scoped",
	// public-invoice-repository.ts (src/server — third query surface)
	// Admin client, but every read resolves the invoice through the
	// token-scoped `public_invoice_by_token` RPC first: no tenant id is ever
	// supplied by the caller. `public-invoice-repository.test.ts` proves the
	// RPC-only lookup never touches a table directly and drops private
	// fields; the payment sub-reads are the classified `public-token`
	// functions in data/payments.ts above; route behavior for
	// GET /api/invoice/public/$token and /invoice/download/$id is probed by
	// the route suite.
	getPublicInvoicePage: "public-token",
	getInvoiceByToken: "public-token",
	// Pure token-shape regex: no client, no query, no tenant id. It only
	// rejects a malformed share token before the RPC is reached.
	isWellFormedPublicInvoiceToken: "pure",
	// Pure header gate: reads only the request's session cookie and
	// User-Agent to decide whether a first view is real. No client, no query,
	// no tenant id.
	shouldTrackPublicInvoiceView: "pure",
	// Admin client UPDATE on invoices: the target id comes from the RPC result
	// for the caller's own share token, never from input, so the write stays
	// on that one invoice.
	recordPublicInvoiceView: "public-token",
	// Admin client INSERT of a payment_claim: the workspace/invoice ids are
	// derived from the bearer token by this same module, never from input; the
	// insert only records an unverified claim (never a payment).
	submitPublicPaymentClaim: "public-token",
	// WP-D: Admin client accept. The workspace and the quote are resolved from
	// the bearer token by this module, never from input; the created invoice is
	// linked to the quote exactly once by a conditional update whose database
	// backstop is the partial unique index `invoices_quote_converted_invoice_unique`.
	submitPublicQuoteAcceptance: "public-token",
};

const DATA_DIR = join(import.meta.dirname);

/**
 * Third query surface: these two `src/server/*.ts` repositories issue their
 * own queries (session-minted client and Supabase admin client) outside
 * `src/server/data/`, so they are enumerated alongside the data layer.
 */
const SERVER_REPOSITORIES = [
	"invoice-repository.ts",
	"public-invoice-repository.ts",
];

type GuardedModule = { label: string; path: string };

function guardedModules(): GuardedModule[] {
	const dataModules = readdirSync(DATA_DIR)
		.filter(
			(file) =>
				file.endsWith(".ts") &&
				!file.includes(".test.") &&
				!file.startsWith("testing"),
		)
		.sort()
		.map((file) => ({
			label: `src/server/data/${file}`,
			path: join(DATA_DIR, file),
		}));
	const serverModules = SERVER_REPOSITORIES.map((file) => ({
		label: `src/server/${file}`,
		path: join(DATA_DIR, "..", file),
	}));
	return [...dataModules, ...serverModules];
}

type ExportScan = {
	/** Exports resolved to a concrete runtime name; each must be classified. */
	names: string[];
	/** Export forms the scanner cannot resolve to a name; each fails. */
	opaque: string[];
};

/**
 * Form-independent export scanner. Resolves every runtime export shape to a
 * name — indented declarations, named list exports (single or multiline,
 * with or without `from`), and `export * as ns` — and reports any export
 * shape it cannot resolve (`export * from`, `export default`, destructuring,
 * unknown syntax) as `opaque` so a new export form fails the guard instead
 * of slipping past it. `export type` / `export interface` are skipped: they
 * are erased at runtime and carry no query surface.
 */
function scanExports(source: string): ExportScan {
	const names = new Set<string>();
	const opaque: string[] = [];
	const lines = source.split(/\r?\n/);

	const addNamedList = (chunk: string) => {
		const open = chunk.indexOf("{");
		const close = chunk.lastIndexOf("}");
		if (open === -1 || close <= open) {
			opaque.push(chunk.trim());
			return;
		}
		for (const part of chunk.slice(open + 1, close).split(",")) {
			const item = part.trim();
			if (!item || item.startsWith("type ")) continue; // inline type export
			const renamed = /^([A-Za-z0-9_$]+)\s+as\s+([A-Za-z0-9_$]+)$/.exec(item);
			names.add(renamed ? renamed[2] : item);
		}
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (!/^[ \t]*export\b/.test(line)) continue;
		const rest = line.replace(/^[ \t]*export/, "");
		// compile-time only — no runtime binding, no query surface
		if (/^\s*(?:declare\s+)?(?:type|interface)\b/.test(rest)) continue;
		// named list export, possibly spread over several lines
		if (/^\s*\{/.test(rest)) {
			let chunk = rest;
			while (!/}/.test(chunk) && i + 1 < lines.length) {
				i += 1;
				chunk += ` ${lines[i]}`;
			}
			addNamedList(chunk);
			continue;
		}
		// `export * as ns from …` names its namespace; bare `export * from`
		// re-exports an unenumerable set and must be expanded by the author.
		if (/^\s*\*/.test(rest)) {
			const namespaced = /^\s*\*\s+as\s+([A-Za-z0-9_$]+)/.exec(rest);
			if (namespaced) names.add(namespaced[1]);
			else opaque.push(line.trim());
			continue;
		}
		const declaration =
			/^\s*(?:default\s+|abstract\s+)?(?:async\s+)?(?:function\s*\*?\s*|class\s+|const\s+|let\s+|var\s+)([A-Za-z0-9_$]+)/.exec(
				rest,
			);
		if (declaration && !/^\s*default\b/.test(rest)) {
			names.add(declaration[1]);
			continue;
		}
		// `export default …`, `export const { a } = …`, or anything else the
		// scanner does not recognise: fail loudly rather than ignore it.
		opaque.push(line.trim());
	}

	return { names: [...names], opaque };
}

describe("tenant isolation coverage guard", () => {
	it("classifies every data-layer and server-repository export", () => {
		const unclassified: string[] = [];
		const opaque: string[] = [];
		const stale = new Set(Object.keys(CLASSIFICATIONS));
		for (const mod of guardedModules()) {
			const source = readFileSync(mod.path, "utf8");
			const scan = scanExports(source);
			for (const name of scan.names) {
				stale.delete(name);
				if (!(name in CLASSIFICATIONS))
					unclassified.push(`${mod.label}:${name}`);
			}
			opaque.push(...scan.opaque.map((entry) => `${mod.label}: ${entry}`));
		}
		expect(
			unclassified,
			`Unclassified data-layer exports — add each to CLASSIFICATIONS ` +
				`with its isolation mechanism (app-scoped / rls-only / public-token / ` +
				`pure / server-admin / session):\n${unclassified.join("\n")}`,
		).toEqual([]);
		expect(
			opaque,
			`Export forms the coverage guard cannot resolve to a name — expand ` +
				`them (or classify the resolved names) so no export can evade the ` +
				`classification guard:\n${opaque.join("\n")}`,
		).toEqual([]);
		expect(
			[...stale],
			"CLASSIFICATIONS lists exports that no longer exist — remove them.",
		).toEqual([]);
	});
});

const API_DIR = join(import.meta.dirname, "..", "..", "routes", "api");

/**
 * The same guarantee for HTTP surfaces: every handler under
 * `src/routes/api/**` must state where its identity comes from (verified
 * session, public token, server secret) so a new route cannot ship without
 * one. Cross-tenant behavioral probes for the id/token-bearing routes live
 * in `src/routes/api/-tenant-isolation.test.ts`.
 */
const ROUTE_CLASSIFICATIONS: Record<string, Classification> = {
	// M5: identity + active workspace from the verified session; the workspace
	// owner's Pro capability and the workspace opt-in are checked server-side,
	// and any non-draft invoice is refused before a provider call.
	"ai/draft.ts": "session",
	// M5: per-workspace AI drafting opt-in. Identity from the verified session;
	// the write is owner-only (resolved server-side).
	"ai/opt-in.ts": "session",
	// Onboarding state: identity from the verified session; read/write run
	// through the service-role client against the server-owned table.
	"onboarding.ts": "session",
	"auth/$.ts": "session",
	"auth/$first/$second.ts": "session",
	"auth/supabase-session.ts": "session",
	// Plan purchase: identity comes from the verified session; an expired,
	// read-only account must still be able to pay, so no tenant write gate.
	"billing/checkout.ts": "session",
	"email/resend/webhook.ts": "server-admin",
	// Scheduler entry point: shared secret (INVOICE_SCHEDULER_SECRET), no
	// session or tenant id in the request.
	"cron/tick.ts": "server-admin",
	// M2: read-only workspace delivery capability for the UI; identity + active
	// workspace from the verified session, owner entitlement read server-side.
	"entitlement/delivery.ts": "session",
	// G2: read-only workspace capabilities for the UI (owner-resolved); identity
	// + active workspace from the verified session, nothing from the body.
	"entitlement/capabilities.ts": "session",
	// G2: the CRM pipeline is Pro. Identity + active workspace from the verified
	// session; the workspace owner's `crm` entitlement is checked server-side
	// (never the body) before the data layer runs. The data layer re-scopes by
	// the resolved workspace and re-checks the owner|member write role.
	"pipeline/board.ts": "session",
	"pipeline/opportunities.ts": "session",
	"integrations/quickbooks/callback.ts": "session",
	"integrations/quickbooks/connect.ts": "session",
	"integrations/xero/callback.ts": "session",
	"integrations/xero/connect.ts": "session",
	// identity + active workspace derived from the session; body is untrusted
	"invoice/audit.ts": "session",
	// `$id` is the public share token, not a row id
	"invoice/download/$id.ts": "public-token",
	"invoice/public/$token.ts": "public-token",
	// WP-A: buyer "I've paid" — token-scoped, rate-limited, evidence only.
	"invoice/public/claim.ts": "public-token",
	// WP-D: buyer "Accept quote" — token-scoped, rate-limited; creates one
	// invoice from the quote resolved by the bearer token.
	"invoice/public/quote-accept.ts": "public-token",
	// WP-A: seller confirm/reject — identity from the verified session; the
	// user-scoped client carries RLS for the claim write.
	"invoice/claims/$id.ts": "session",
	// WP-A: seller claim list for one invoice — session; the repository
	// resolves the invoice through the caller's active workspace.
	"invoice/claims.index.ts": "session",
	"invoice/scheduled.ts": "server-admin",
	// invoice read goes through getById(session client, session user, id)
	"invoice/send/$id.ts": "session",
	// Private submission endpoint; identity comes from the verified request session.
	"invoice/submission/$id.ts": "session",
	"invoice/submissions/scheduled.ts": "server-admin",
	"payments/bachs/initialize.ts": "public-token",
	"payments/bachs/webhook.ts": "server-admin",
	"reminders/send-queue.ts": "session",
	"security/link-stepup/request.ts": "session",
	"security/link-stepup/status.ts": "session",
	"security/link-stepup/verify.ts": "session",
	"test/fixtures.ts": "test-only",
	// WP-E: identity + active workspace + caller role come from the verified
	// session; the owner-only invite writes through the service-role client.
	"workspace/members.ts": "session",
};

function routeFiles(dir: string, prefix = ""): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			found.push(...routeFiles(join(dir, entry.name), relative));
		} else if (entry.name.endsWith(".ts") && !entry.name.includes(".test.")) {
			found.push(relative);
		}
	}
	return found.sort();
}

describe("tenant isolation coverage guard — API routes", () => {
	it("classifies every API route handler", () => {
		const files = routeFiles(API_DIR);
		const unclassified = files.filter(
			(file) => !(file in ROUTE_CLASSIFICATIONS),
		);
		const stale = Object.keys(ROUTE_CLASSIFICATIONS).filter(
			(file) => !files.includes(file),
		);
		expect(
			unclassified,
			`Unclassified API routes — add each to ROUTE_CLASSIFICATIONS with ` +
				`its identity source (session / public-token / server-admin / ` +
				`test-only):\n${unclassified.join("\n")}`,
		).toEqual([]);
		expect(
			stale,
			"ROUTE_CLASSIFICATIONS lists route files that no longer exist.",
		).toEqual([]);
	});
});
