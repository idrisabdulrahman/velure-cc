import { isInvoiceIssued } from "../invoice-numbering";
import type { Supabase } from "../workspaces";

/**
 * WP3 — an in-memory Supabase client double with NO row-level security.
 *
 * The A10 data layer is "RLS-pure": every function takes a USER-scoped client
 * and either (a) additionally scopes its queries by the workspace/owner id it
 * resolves from the verified session, or (b) relies on RLS alone. This fake
 * deliberately enforces NOTHING: it answers every query from a plain table
 * store. A workspace-B caller therefore sees workspace-A rows for exactly the
 * functions whose queries carry no app-layer tenancy filter — which is what
 * `tenant-isolation.test.ts` asserts against.
 *
 * The fake is intentionally loud: unknown tables, unsupported embedded
 * resource selects, and unknown builder methods throw instead of silently
 * returning empty results, so a new query shape in the data layer fails the
 * suite rather than making it vacuously green. The single supported embed is
 * `workspace_members → workspaces` (joined on `workspace_id`), used by
 * `listWorkspaces`.
 */

type Row = Record<string, unknown>;

export type FakeTables = Record<string, Row[]>;

type SimpleFilter = {
	kind: "eq" | "neq" | "is" | "gt" | "gte" | "lt" | "lte";
	column: string;
	value: unknown;
};
type InFilter = { kind: "in"; column: string; values: unknown[] };
type Filter = SimpleFilter | InFilter;

type Result = { data: unknown; error: unknown; count?: number | null };

/**
 * Process-wide id sequence for inserted rows. A per-builder counter restarted at
 * 0 for every `from(...).insert(...)`, so two separate inserts produced the SAME
 * id and an `update().eq("id", ...)` then hit both rows. Ids only need to be
 * unique inside one fake store, and a module counter guarantees that.
 */
let fakeIdSequence = 0;

function matches(row: Row, filter: Filter): boolean {
	const actual = row[filter.column];
	switch (filter.kind) {
		case "eq":
			return actual === filter.value;
		case "neq":
			return actual !== filter.value;
		case "is":
			return filter.value === null
				? actual === null || actual === undefined
				: actual === filter.value;
		case "in":
			return filter.values.includes(actual);
		case "gt":
			return compare(actual, filter.value) > 0;
		case "gte":
			return compare(actual, filter.value) >= 0;
		case "lt":
			return compare(actual, filter.value) < 0;
		case "lte":
			return compare(actual, filter.value) <= 0;
	}
}

function compare(a: unknown, b: unknown): number {
	if (a === b) return 0;
	if (a === null || a === undefined) return -1;
	if (b === null || b === undefined) return 1;
	if (typeof a === "number" && typeof b === "number") return a - b;
	return String(a) < String(b) ? -1 : 1;
}

function project(
	cols: string | null,
	rows: Row[],
	tables?: FakeTables,
	table?: string,
): unknown {
	if (cols === null || cols === "*") return rows;
	if (cols.includes("(")) {
		return projectEmbed(cols, rows, tables, table);
	}
	const wanted = cols
		.split(",")
		.map((column) => column.trim())
		.filter(Boolean);
	return rows.map((row) => {
		const out: Row = {};
		for (const column of wanted) out[column] = row[column];
		return out;
	});
}

/**
 * The one embedded join the data layer uses that this fake supports:
 * `workspace_members → workspaces` via `workspace_id`. Any other embed
 * still throws loudly.
 */
function projectEmbed(
	cols: string,
	rows: Row[],
	tables?: FakeTables,
	table?: string,
): unknown {
	const embed = /workspaces\(([^)]+)\)/.exec(cols);
	const plain = cols
		.replace(/workspaces\([^)]+\)/, "")
		.split(",")
		.map((column) => column.trim())
		.filter(Boolean);
	if (!embed || table !== "workspace_members" || !tables) {
		throw new Error(
			`fake-db: embedded resource selects are not supported (${cols})`,
		);
	}
	const nested = embed[1]
		.split(",")
		.map((column) => column.trim())
		.filter(Boolean);
	const workspaces = tables.workspaces ?? [];
	return rows.map((row) => {
		const related = workspaces.find(
			(candidate) => candidate.id === row.workspace_id,
		);
		const out: Row = {};
		for (const column of plain) out[column] = row[column];
		if (related) {
			const nestedOut: Row = {};
			for (const column of nested) nestedOut[column] = related[column];
			out.workspaces = nestedOut;
		} else {
			out.workspaces = null;
		}
		return out;
	});
}

const MULTIPLE_ROWS = {
	code: "PGRST116",
	message: "fake-db: multiple rows returned where single was expected",
};

/**
 * PostgREST's default cap on an UNBOUNDED read (Supabase `max-rows`). The
 * fake emulates it for plain SELECTs so a data-layer query that must page (or
 * must filter) fails here instead of passing against an infinite store.
 * Explicit `.limit()` / `.range()` windows and `count: head` queries are not
 * capped, and write paths deliberately keep matching every row so a partial
 * write can never hide behind a green test.
 */
const DEFAULT_MAX_ROWS = 1000;

/**
 * Emulation of `invoices_workspace_number_unique` (migration 20261020000000):
 * every writer rejects duplicate (workspace_id, invoice_number) pairs with
 * SQLSTATE 23505, matching the database unique index.
 */
function uniqueNumberViolation(
	existing: Row[],
	incoming: Row[],
): Result | null {
	const seen = new Set<string>();
	const keyOf = (row: Row) =>
		row.workspace_id === undefined || row.invoice_number === undefined
			? null
			: `${row.workspace_id} ${row.invoice_number}`;
	for (const row of existing) {
		const key = keyOf(row);
		if (key) seen.add(key);
	}
	for (const row of incoming) {
		const key = keyOf(row);
		if (!key) continue;
		if (seen.has(key)) {
			return {
				data: null,
				error: {
					code: "23505",
					message:
						'duplicate key value violates unique constraint "invoices_workspace_number_unique"',
					details: `Key (${key.replace(" ", ", ")}) already exists.`,
					hint: null,
				},
			};
		}
		seen.add(key);
	}
	return null;
}

function duplicateKeyResult(constraint: string, key: string): Result {
	return {
		data: null,
		error: {
			code: "23505",
			message: `duplicate key value violates unique constraint "${constraint}"`,
			details: `Key (${key.replace(/:/g, ", ")}) already exists.`,
			hint: null,
		},
	};
}

/**
 * Emulation of the two scheduler indexes the T1 jobs depend on:
 *
 *   * `reminder_events_invoice_stage_channel_unique` (migration
 *     20261029000000) — partial unique on (invoice_id, stage, channel) WHERE
 *     status <> 'failed', so one *live* reminder event exists per tuple and a
 *     `failed` row does not block a retry;
 *   * `recurring_invoice_runs` unique (schedule_id, period_key) (migration
 *     20260814234545) — one generation ledger row per schedule and period.
 *
 * Both return the same 23505 shape the app handles (`queueReminderEvent`
 * converts it to a skip; `generateOne` lets the unique constraint be the
 * race backstop).
 */
function schedulerUniqueViolation(
	table: string,
	existing: Row[],
	incoming: Row[],
): Result | null {
	if (table === "reminder_events") {
		const key = (row: Row) => `${row.invoice_id}:${row.stage}:${row.channel}`;
		const live = new Set(
			existing.filter((row) => row.status !== "failed").map(key),
		);
		for (const row of incoming) {
			if (row.status === "failed") continue;
			if (live.has(key(row))) {
				return duplicateKeyResult(
					"reminder_events_invoice_stage_channel_unique",
					key(row),
				);
			}
			live.add(key(row));
		}
		return null;
	}
	if (table === "recurring_invoice_runs") {
		const key = (row: Row) => `${row.schedule_id}:${row.period_key}`;
		const seen = new Set(existing.map(key));
		for (const row of incoming) {
			if (seen.has(key(row))) {
				return duplicateKeyResult(
					"recurring_invoice_runs_schedule_id_period_key_key",
					key(row),
				);
			}
			seen.add(key(row));
		}
		return null;
	}
	return null;
}

function submissionUniqueViolation(
	table: string,
	existing: Row[],
	incoming: Row[],
): Result | null {
	const uniqueFields =
		table === "invoice_submission_queue"
			? [
					["workspace_id", "invoice_id"],
					["workspace_id", "idempotency_key"],
				]
			: table === "invoice_submission_attempts"
				? [["workspace_id", "submission_id", "attempt_number", "event_type"]]
				: [];
	for (const fields of uniqueFields) {
		const key = (row: Row) => fields.map((field) => row[field]).join(":");
		const seen = new Set(existing.map(key));
		for (const row of incoming) {
			if (seen.has(key(row)))
				return {
					data: null,
					error: { code: "23505", message: "duplicate submission record" },
				};
			seen.add(key(row));
		}
	}
	return null;
}

class FakeBuilder implements PromiseLike<Result> {
	private action: "select" | "insert" | "update" | "delete" = "select";
	private filters: Filter[] = [];
	private columns: string | null = null;
	private values: Row[] | null = null;
	private patch: Row | null = null;
	private head = false;
	private limitValue: number | null = null;
	private rangeValue: { from: number; to: number } | null = null;
	private orderValues: Array<{ column: string; ascending: boolean }> = [];
	private terminal: "none" | "single" | "maybeSingle" = "none";

	constructor(
		private readonly tables: FakeTables,
		private readonly table: string,
	) {
		if (!(table in tables)) {
			throw new Error(`fake-db: unknown table "${table}"`);
		}
	}

	select(columns = "*", options?: { count?: string; head?: boolean }) {
		void options;
		this.columns = columns;
		if (options?.head) this.head = true;
		return this;
	}

	/** supabase-js accepts a single row or a batch; both are supported. */
	insert(values: Row | Row[]) {
		this.action = "insert";
		this.values = Array.isArray(values) ? values : [values];
		return this;
	}

	update(patch: Row) {
		this.action = "update";
		this.patch = patch;
		return this;
	}

	delete() {
		this.action = "delete";
		return this;
	}

	eq(column: string, value: unknown) {
		this.filters.push({ kind: "eq", column, value });
		return this;
	}

	neq(column: string, value: unknown) {
		this.filters.push({ kind: "neq", column, value });
		return this;
	}

	is(column: string, value: unknown) {
		this.filters.push({ kind: "is", column, value });
		return this;
	}

	in(column: string, values: unknown[]) {
		this.filters.push({ kind: "in", column, values });
		return this;
	}

	gt(column: string, value: unknown) {
		this.filters.push({ kind: "gt", column, value });
		return this;
	}

	gte(column: string, value: unknown) {
		this.filters.push({ kind: "gte", column, value });
		return this;
	}

	lt(column: string, value: unknown) {
		this.filters.push({ kind: "lt", column, value });
		return this;
	}

	lte(column: string, value: unknown) {
		this.filters.push({ kind: "lte", column, value });
		return this;
	}

	order(column: string, options?: { ascending?: boolean }) {
		this.orderValues.push({ column, ascending: options?.ascending !== false });
		return this;
	}

	limit(value: number) {
		this.limitValue = value;
		return this;
	}

	/** Inclusive [from, to] row window — the PostgREST `Range` header. */
	range(from: number, to: number) {
		this.rangeValue = { from, to };
		return this;
	}

	single() {
		this.terminal = "single";
		return this;
	}

	maybeSingle() {
		this.terminal = "maybeSingle";
		return this;
	}

	private selected(): Row[] {
		const rows = this.tables[this.table] as Row[];
		let out = rows.filter((row) =>
			this.filters.every((filter) => matches(row, filter)),
		);
		if (this.orderValues.length > 0) {
			// Apply every ORDER BY key in declaration order, matching PostgREST:
			// the first key dominates and each later key breaks earlier ties.
			const keys = this.orderValues;
			out = [...out].sort((a, b) => {
				for (const { column, ascending } of keys) {
					const cmp = ascending
						? compare(a[column], b[column])
						: compare(b[column], a[column]);
					if (cmp !== 0) return cmp;
				}
				return 0;
			});
		}
		if (this.rangeValue) {
			const { from, to } = this.rangeValue;
			out = out.slice(from, to + 1);
		} else if (this.limitValue !== null) {
			out = out.slice(0, this.limitValue);
		} else if (this.action === "select" && !this.head) {
			out = out.slice(0, DEFAULT_MAX_ROWS);
		}
		return out;
	}

	private execute(): Result {
		const rows = this.tables[this.table] as Row[];
		if (this.action === "select") {
			const matched = this.selected();
			if (this.head) return { data: null, error: null, count: matched.length };
			const data = project(this.columns, matched, this.tables, this.table);
			if (this.terminal === "maybeSingle") {
				if (matched.length > 1) return { data: null, error: MULTIPLE_ROWS };
				return { data: (data as Row[])[0] ?? null, error: null };
			}
			if (this.terminal === "single") {
				if (matched.length !== 1) return { data: null, error: MULTIPLE_ROWS };
				return { data: (data as Row[])[0], error: null };
			}
			return { data, error: null };
		}
		if (this.action === "insert") {
			// Model the real DB constraint (migration 20261020000000): the
			// unique index on invoices (workspace_id, invoice_number) rejects
			// duplicate numbers for EVERY writer, fake included.
			const violation = uniqueNumberViolation(rows, this.values ?? []);
			if (violation) return violation;
			const submissionViolation = submissionUniqueViolation(
				this.table,
				rows,
				this.values ?? [],
			);
			if (submissionViolation) return submissionViolation;
			const schedulerViolation = schedulerUniqueViolation(
				this.table,
				rows,
				this.values ?? [],
			);
			if (schedulerViolation) return schedulerViolation;
			const inserted = (this.values ?? []).map((raw) => {
				const value = { ...raw };
				if (this.table === "invoice_submission_queue") {
					value.idempotency_key ??= `generated-key-${rows.length + 1}`;
					value.status ??= "queued";
					value.attempt_count ??= 0;
					value.max_attempts ??= 5;
					value.next_attempt_at ??= new Date(0).toISOString();
					value.lease_expires_at ??= null;
					value.provider ??= "mock";
				}
				if (value.id === undefined) {
					value.id = `${this.table}-row-${++fakeIdSequence}`;
				}
				rows.push(value);
				return value;
			});
			const data = project(
				this.columns,
				inserted,
				this.tables,
				this.table,
			) as Row[];
			if (this.terminal === "single") {
				if (inserted.length !== 1) {
					return { data: null, error: MULTIPLE_ROWS };
				}
				return { data: data[0] ?? null, error: null };
			}
			if (this.terminal === "maybeSingle") {
				if (inserted.length > 1) {
					return { data: null, error: MULTIPLE_ROWS };
				}
				return { data: data[0] ?? null, error: null };
			}
			return { data, error: null };
		}
		const matched = this.selected();
		if (this.action === "update") {
			if (
				this.table === "invoices" &&
				this.patch &&
				"invoice_number" in this.patch
			) {
				// Unique-index emulation on the update path: a renumbering that
				// would collide with another row fails before anything mutates.
				const candidates = matched.map((row) => ({
					...row,
					...(this.patch as Row),
				}));
				const others = rows.filter((row) => !matched.includes(row));
				const violation = uniqueNumberViolation(others, candidates);
				if (violation) return violation;
			}
			for (const row of matched) Object.assign(row, this.patch ?? {});
		} else {
			const doomed = new Set(matched);
			this.tables[this.table] = rows.filter((row) => !doomed.has(row));
		}
		if (this.terminal === "single" && matched.length !== 1) {
			return { data: null, error: MULTIPLE_ROWS };
		}
		const data = project(
			this.action === "update" ? this.columns : null,
			matched,
			this.tables,
			this.table,
		) as Row[];
		if (this.terminal !== "none") return { data: data[0] ?? null, error: null };
		return { data, error: null };
	}

	// biome-ignore lint/suspicious/noThenProperty: a PostgREST builder is an awaitable thenable — the fake must answer `await client.from(...)...` exactly like supabase-js does. The rule targets accidental `then` in domain classes; here it is the contract under test.
	then<TResult1 = Result, TResult2 = never>(
		onfulfilled?: ((value: Result) => TResult1 | PromiseLike<TResult1>) | null,
		onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
	): PromiseLike<TResult1 | TResult2> {
		return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
	}
}

export type FakeSupabase = { client: Supabase; tables: FakeTables };

/**
 * Build a no-RLS Supabase double over a plain table store. The store is
 * shared by reference: tests can mutate/inspect it directly before and
 * after calling data-layer functions.
 */
export function createFakeSupabase(
	tables: FakeTables,
	options: Readonly<{ onFrom?: (table: string) => void }> = {},
): FakeSupabase {
	// M5: the distributed fixed-window limiter, modelled per fake client so a
	// route test can exercise the allow/deny boundary without a database.
	const rateWindows = new Map<string, number>();
	const client = {
		from(table: string) {
			options.onFrom?.(table);
			return new FakeBuilder(tables, table);
		},
		// Models the two RPCs WP8 adds (see the migrations each one ships
		// with). Anything else still throws loudly, per the fake's contract.
		rpc(name: string, args: Record<string, unknown> = {}) {
			if (name === "allocate_invoice_number") {
				return Promise.resolve(
					allocateInvoiceNumber(tables, {
						workspaceId: String(args.p_workspace_id),
						prefix: String(args.p_prefix ?? "INV"),
						year: Number(args.p_year),
						minimumSequence: Number(args.p_minimum_sequence ?? 1),
						reserveOnly: Boolean(args.p_reserve_only),
					}),
				);
			}
			if (name === "has_issued_invoice") {
				const workspaceId = String(args.p_workspace_id);
				const issued = (tables.invoices ?? []).some(
					(row) => row.workspace_id === workspaceId && rowIsIssued(row),
				);
				return Promise.resolve({ data: issued, error: null });
			}
			if (name === "correct_invoice") {
				return Promise.resolve(
					correctInvoiceRpc(tables, {
						invoiceId: String(args.p_invoice_id),
						reason: String(args.p_reason ?? ""),
						newState: (args.p_new_state ?? {}) as Row,
					}),
				);
			}
			if (name === "grace_delete_invoice") {
				const id = String(args.p_invoice_id);
				const rows = tables.invoices ?? [];
				const index = rows.findIndex((row) => row.id === id);
				if (index === -1) {
					return Promise.resolve({
						data: null,
						error: { message: "Invoice not found" },
					});
				}
				rows.splice(index, 1);
				return Promise.resolve({
					data: { deleted: true, invoiceId: id },
					error: null,
				});
			}
			if (name === "mint_invoice_token") {
				return Promise.resolve(
					mintInvoiceTokenRpc(tables, String(args.p_invoice_id)),
				);
			}
			if (name === "consume_public_rate_limit") {
				// Mirror of `public.consume_public_rate_limit`: a fixed-window
				// counter keyed by (key_hash, window_start). `input_key_hash` is
				// already a hash in the caller, so the raw identifier never lands
				// here either.
				const key = `${String(args.input_key_hash)}:${String(args.input_window_start)}`;
				const limit = Number(args.input_limit);
				const count = rateWindows.get(key) ?? 0;
				if (count >= limit) {
					return Promise.resolve({ data: false, error: null });
				}
				rateWindows.set(key, count + 1);
				return Promise.resolve({ data: true, error: null });
			}
			throw new Error(`fake-db: rpc "${name}" is not supported`);
		},
	};
	return { client: client as unknown as Supabase, tables };
}

/**
 * Snake-case adapter for the ONE issued predicate: `isInvoiceIssued` is
 * written against the camelCase document shape (and mirrors
 * `public.invoice_is_issued` 1:1), while fake rows are raw column names.
 * Keeping the predicate itself single-sourced is the point — the fake must
 * agree with the SQL about what "issued" means.
 */
function rowIsIssued(row: Row): boolean {
	// Timestamp columns arrive as ISO strings in real rows; the predicate is
	// numeric, so normalize exactly like `epoch()` in invoices.ts.
	const epoch = (value: unknown): number | null => {
		if (typeof value === "number") return value;
		if (typeof value === "string") {
			const parsed = Date.parse(value);
			return Number.isFinite(parsed) ? parsed : null;
		}
		return null;
	};
	return isInvoiceIssued({
		deliveredAt: epoch(row.delivered_at),
		paidAt: epoch(row.paid_at),
		paymentReference: (row.payment_reference as string | null) ?? null,
		paymentAmount: (row.payment_amount as number | null) ?? null,
		status: (row.status as string | null) ?? null,
		lifecycle: (row.lifecycle as Record<string, unknown> | null) ?? null,
	});
}

/**
 * Mirror of `app.owner_has_delivery` (migration 20261204000002): internal, or
 * active starter/pro inside the paid period. Missing row / trial / free /
 * lapsed fail closed.
 */
function fakeOwnerHasDelivery(tables: FakeTables, ownerId: string): boolean {
	const entitlement = (tables.account_entitlements ?? []).find(
		(row) => row.owner_id === ownerId,
	);
	if (!entitlement) return false;
	if (entitlement.status === "internal") return true;
	if (entitlement.status !== "active") return false;
	if (entitlement.plan !== "starter" && entitlement.plan !== "pro")
		return false;
	const paidUntil = entitlement.paid_until;
	if (typeof paidUntil !== "string") return false;
	const ms = Date.parse(paidUntil);
	return Number.isFinite(ms) && ms > Date.now();
}

/**
 * Model of `public.mint_invoice_token` (migration 20261204000002). Mirrors the
 * gates the data layer depends on: an existing token wins, the workspace
 * owner's effective plan must grant delivery, and an issued token-less row can
 * still be minted (the fake has no C2 trigger; the SQL migration comment pins
 * the real bypass).
 */
function mintInvoiceTokenRpc(
	tables: FakeTables,
	invoiceId: string,
): { data: unknown; error: unknown } {
	const row = (tables.invoices ?? []).find(
		(candidate) => candidate.id === invoiceId,
	);
	if (!row) {
		return {
			data: null,
			error: { message: "Invoice not found", code: "P0002" },
		};
	}
	if (
		typeof row.token === "string" &&
		row.token.trim() !== "" &&
		!row.token_revoked_at
	) {
		return { data: row.token, error: null };
	}
	const ownerId = (tables.workspaces ?? []).find(
		(workspace) => workspace.id === row.workspace_id,
	)?.owner_id;
	if (typeof ownerId !== "string" || !fakeOwnerHasDelivery(tables, ownerId)) {
		return {
			data: null,
			error: {
				message:
					"CAPABILITY_REQUIRED: delivery is not included in this account's plan",
				code: "PT403",
			},
		};
	}
	const token = `pub-${crypto.randomUUID()}`;
	row.token = token;
	// Mirrors the hardened SQL: a fresh mint clears the revoked marker as well
	// as writing the new token.
	row.token_revoked_at = null;
	row.updated_at = new Date().toISOString();
	return { data: token, error: null };
}

/**
 * Model of `public.correct_invoice` (migration 20261204000001). It mirrors the
 * transactional shape the data layer depends on: materialise the locked current
 * row as its version, apply the new state, append the new version, bump
 * `current_version`. It deliberately does NOT enforce the C2/C3 SQL guard — the
 * fake has no triggers; the migration contract test pins that behavior.
 */
function correctInvoiceRpc(
	tables: FakeTables,
	args: { invoiceId: string; reason: string; newState: Row },
): { data: unknown; error: unknown } {
	const rows = tables.invoices ?? [];
	const row = rows.find((candidate) => candidate.id === args.invoiceId);
	if (!row) return { data: null, error: { message: "Invoice not found" } };
	if (!rowIsIssued(row)) {
		return {
			data: null,
			error: {
				message:
					"INVOICE_NOT_ISSUED: only issued invoices are corrected by version",
			},
		};
	}
	if (!args.reason.trim()) {
		return {
			data: null,
			error: { message: "A correction reason is required" },
		};
	}
	if (!tables.invoice_versions) tables.invoice_versions = [];
	const versions = tables.invoice_versions;
	const currentVersion = Math.max(Number(row.current_version ?? 1), 1);
	const now = new Date().toISOString();
	const pushVersion = (version: number, document: Row) => {
		fakeIdSequence += 1;
		versions.push({
			id: `version-${fakeIdSequence}`,
			workspace_id: row.workspace_id,
			invoice_id: row.id,
			version,
			document: { ...document },
			reason: args.reason.trim(),
			actor_id: "fake-user",
			actor_type: "user",
			created_at: now,
		});
	};
	if (
		!versions.some(
			(candidate) =>
				candidate.invoice_id === row.id &&
				Number(candidate.version) === currentVersion,
		)
	) {
		pushVersion(currentVersion, row);
	}
	const newVersion = currentVersion + 1;
	const state = args.newState;
	Object.assign(row, {
		customer_name: state.customer_name,
		customer_po_number: state.customer_po_number,
		issue_date: state.issue_date,
		due_date: state.due_date,
		payment_details: state.payment_details,
		payment_link: state.payment_link,
		notes: state.notes,
		internal_notes: state.internal_notes,
		template_settings: state.template_settings,
		line_items: state.line_items,
		compliance: state.compliance,
		current_version: newVersion,
		corrected_at: now,
	});
	pushVersion(newVersion, row);
	return {
		data: { version: newVersion, correctedAt: now },
		error: null,
	};
}

/**
 * Model of `public.allocate_invoice_number` (migration 20261020000000).
 *
 * The real function is ONE atomic `INSERT … ON CONFLICT DO UPDATE …
 * RETURNING` that takes the row lock, so concurrent callers serialize. This
 * mirror is a synchronous read-modify-write: JavaScript runs it without an
 * await inside, so no interleaving is possible — the same guarantee by a
 * different mechanism. The floor (`greatest(last_value + 1, minimum)`) and
 * the reserve mode (`greatest(last_value, minimum)`) match the SQL, as does
 * the monotone advance of the human-facing preview in
 * `workspaces.next_invoice_sequence`.
 */
function allocateInvoiceNumber(
	tables: FakeTables,
	args: {
		workspaceId: string;
		prefix: string;
		year: number;
		minimumSequence: number;
		reserveOnly: boolean;
	},
): { data: unknown; error: unknown } {
	// Mirrors the SQL: `left(regexp_replace(prefix, '[^A-Z0-9]', '', 'g'), 12)`
	// (case-sensitive — lowercase is stripped, exactly like the migration).
	const prefix = args.prefix.replace(/[^A-Z0-9]/g, "").slice(0, 12) || "INV";
	const minimum = Math.max(
		Number.isFinite(args.minimumSequence) ? args.minimumSequence : 1,
		1,
	);
	if (!tables.invoice_number_sequences) {
		tables.invoice_number_sequences = [];
	}
	const sequences = tables.invoice_number_sequences;
	let row = sequences.find(
		(candidate) =>
			candidate.workspace_id === args.workspaceId &&
			candidate.prefix === prefix &&
			candidate.year === args.year,
	);
	let sequence: number;
	if (!row) {
		sequence = minimum;
		row = {
			workspace_id: args.workspaceId,
			prefix,
			year: args.year,
			last_value: sequence,
			updated_at: new Date().toISOString(),
		};
		sequences.push(row);
	} else {
		sequence = args.reserveOnly
			? Math.max(Number(row.last_value), minimum)
			: Math.max(Number(row.last_value) + 1, minimum);
		row.last_value = sequence;
	}
	const workspace = (tables.workspaces ?? []).find(
		(candidate) => candidate.id === args.workspaceId,
	);
	if (workspace) {
		workspace.next_invoice_sequence = Math.max(
			sequence + 1,
			Number(workspace.next_invoice_sequence ?? 1),
		);
	}
	return { data: sequence, error: null };
}
