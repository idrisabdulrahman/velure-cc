import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * WP-1 — account entitlement migration contract (authored, not applied).
 *
 * The database is the enforcement boundary: one trial clock per owner account,
 * a BEFORE-write guard on the user-writable tenant tables, and a monotonic
 * service-role fulfilment RPC. These checks lock the invariants a reviewer
 * cares about without connecting to a database.
 */

const sql = readFileSync(
	fileURLToPath(
		new URL(
			"../../../supabase/migrations/20261127000000_account_entitlements.sql",
			import.meta.url,
		),
	),
	"utf8",
);

const downIndex = sql.indexOf("-- down");
const upSql = downIndex === -1 ? sql : sql.slice(0, downIndex);
const downSql = downIndex === -1 ? "" : sql.slice(downIndex);

/** Executable SQL only: the file documents itself in `--` prose. */
const upBody = upSql
	.split("\n")
	.filter((line) => !line.trimStart().startsWith("--"))
	.join("\n");

/** The explicit table/operation list inside the trigger-attachment DO block. */
const triggerTargets =
	upBody.match(/from \(values([\s\S]*?)\) as t\(table_name, op\)/i)?.[1] ?? "";

function targetAttached(table: string, op: string): boolean {
	return new RegExp(`\\('${table}', '${op}'\\)`).test(triggerTargets);
}

/**
 * The exact gated surface. `workspaces` gets UPDATE/DELETE only (INSERT starts
 * the clock); the two tables without a DELETE policy get INSERT/UPDATE only.
 */
const EXPECTED_GUARDS: Record<string, string[]> = {
	workspaces: ["update", "delete"],
	workspace_members: ["insert"],
	tax_profiles: ["insert", "update", "delete"],
	clients: ["insert", "update", "delete"],
	products: ["insert", "update", "delete"],
	invoices: ["insert", "update", "delete"],
	payment_transactions: ["insert", "update", "delete"],
	payment_charges: ["insert", "update", "delete"],
	recurring_invoice_schedules: ["insert", "update", "delete"],
	recurring_invoice_runs: ["insert", "update", "delete"],
	invoice_delivery_events: ["insert", "update", "delete"],
	email_events: ["insert", "update", "delete"],
	reminder_rules: ["insert", "update", "delete"],
	reminder_runs: ["insert", "update", "delete"],
	reminder_events: ["insert", "update", "delete"],
	collections_cases: ["insert", "update", "delete"],
	integration_sync_jobs: ["insert", "update", "delete"],
	integration_logs: ["insert", "update", "delete"],
	expenses: ["insert", "update"],
	payment_claims: ["insert", "update"],
};

describe("account entitlement migration", () => {
	it("declares the entitlement enum exactly once", () => {
		expect(upBody).toMatch(
			/create type public\.entitlement_status as enum \(\s*'trial',\s*'active',\s*'expired',\s*'internal'\s*\)/i,
		);
		expect(
			upBody.match(/create type public\.entitlement_status/gi) ?? [],
		).toHaveLength(1);
	});

	it("declares the entitlement table with the expected columns", () => {
		expect(upBody).toMatch(/create table public\.account_entitlements \(/i);
		expect(upBody).toMatch(/owner_id text primary key/i);
		expect(upBody).toMatch(
			/status public\.entitlement_status not null default 'trial'/i,
		);
		expect(upBody).toMatch(
			/trial_started_at timestamptz not null default now\(\)/i,
		);
		expect(upBody).toMatch(/trial_ends_at timestamptz not null/i);
		expect(upBody).toMatch(/^\s*plan text,\s*$/im);
		expect(upBody).toMatch(/^\s*paid_until timestamptz,\s*$/im);
		expect(upBody).toMatch(/^\s*renewal_reminder_sent_for timestamptz,\s*$/im);
		expect(upBody).toMatch(/created_at timestamptz not null default now\(\)/i);
		expect(upBody).toMatch(/updated_at timestamptz not null default now\(\)/i);
		// An `active` row must carry a period; the guard fails closed and the
		// UI hides Pro otherwise, so the table forbids the ambiguous state.
		expect(upBody).toMatch(
			/constraint account_entitlements_active_has_period[\s\S]*?status <> 'active' or paid_until is not null/i,
		);
	});

	it("enables RLS with an own-row SELECT and no authenticated writes", () => {
		expect(upBody).toMatch(
			/alter table public\.account_entitlements enable row level security/i,
		);
		expect(upBody).toMatch(
			/revoke all on table public\.account_entitlements from public, anon, authenticated/i,
		);
		expect(upBody).toMatch(
			/grant select on table public\.account_entitlements to authenticated/i,
		);
		expect(upBody).toMatch(
			/create policy account_entitlements_select[\s\S]*?using \(owner_id = app\.current_user_id\(\)\)/i,
		);
		expect(upBody).not.toMatch(
			/create policy account_entitlements_(insert|update|delete)/i,
		);
	});

	it("seeds a 14-day trial per owner on workspace insert, never resetting it", () => {
		const seedBlock =
			upBody.match(
				/create or replace function app\.seed_account_entitlement\(\)[\s\S]*?end;\s*\$\$;/i,
			)?.[0] ?? "";
		expect(seedBlock).toMatch(/security definer/i);
		expect(seedBlock).toMatch(/set search_path = public, pg_temp/i);
		expect(seedBlock).toMatch(/app\.is_internal_owner\(new\.owner_id\)/i);
		expect(seedBlock).toContain("interval '14 days'");
		expect(seedBlock).toMatch(
			/case\s+when v_internal then 'internal'::public\.entitlement_status\s+else 'trial'::public\.entitlement_status\s+end/i,
		);
		expect(seedBlock).toMatch(
			/insert into public\.account_entitlements \([\s\S]*?new\.owner_id,/i,
		);
		expect(seedBlock).toMatch(/on conflict \(owner_id\) do nothing/i);
		expect(upBody).toMatch(
			/after insert on public\.workspaces\s+for each row/i,
		);
	});

	it("shares one internal-owner list between the seed and the backfill", () => {
		expect(upBody).toMatch(
			/create or replace function app\.is_internal_owner\(p_owner_id text\)/i,
		);
		expect(upBody).toMatch(
			/insert into public\.account_entitlements \([\s\S]*?select distinct[\s\S]*?from public\.workspaces w/i,
		);
		expect(upBody).toMatch(
			/update public\.account_entitlements e[\s\S]*?where app\.is_internal_owner\(e\.owner_id\)/i,
		);
		for (const prefix of ["a10-rls-%", "a10-%", "e2e-%", "test-%", "ci-%"]) {
			expect(upBody).toContain(`'${prefix}'`);
		}
		expect(upSql).toContain("-- ALLOWLIST:");
		expect(upBody).toContain("array['roxxam01@gmail.com']::text[]");
		expect(upBody).not.toContain("array[]::text[]");
		expect(upBody).toMatch(/lower\(u\.email\) = any/i);
	});

	// A local `supabase db reset` replay caught this: inside an INSERT's VALUES
	// list a bare `'trial'` is inferred as `unknown` and coerced, but a `CASE`
	// expression collapses to `text`, which Postgres refuses to assign to the
	// enum. Every status literal that reaches an enum column through an
	// expression must be cast explicitly.
	it("casts status literals that flow through an expression into the enum", () => {
		expect(upBody).toMatch(
			/case\s+when v_internal then 'internal'::public\.entitlement_status\s+else 'trial'::public\.entitlement_status\s+end/i,
		);
		expect(upBody).toMatch(/'trial'::public\.entitlement_status,\s*now\(\),/i);
		expect(upBody).toMatch(
			/'active'::public\.entitlement_status, now\(\), now\(\), p_plan, p_paid_until/i,
		);
	});

	it("guards only the authenticated role and raises PT403 / ACCOUNT_READ_ONLY", () => {
		const guardBlock =
			upBody.match(
				/create or replace function app\.assert_account_can_write\(\)[\s\S]*?end;\s*\$\$;/i,
			)?.[0] ?? "";
		expect(guardBlock).toMatch(/security definer/i);
		expect(guardBlock).toMatch(/set search_path = public, pg_temp/i);
		expect(guardBlock).toMatch(
			/coalesce\(auth\.role\(\), ''\) <> 'authenticated'/i,
		);
		expect(guardBlock).toMatch(/v_row ->> 'owner_id'/i);
		expect(guardBlock).toMatch(/v_row ->> 'workspace_id'/i);
		// The workspace must be resolved FIRST. A row `owner_id` is not pinned
		// by RLS on workspace-scoped tables (`clients_insert` only checks
		// membership), so trusting it first is a guard bypass: an expired owner
		// could send a made-up owner_id, miss the entitlement row, and hit the
		// fail-open branch.
		const workspaceIndex = guardBlock.search(
			/if v_row ->> 'workspace_id' is not null/i,
		);
		const ownerFallbackIndex = guardBlock.search(
			/if v_owner is null then\s+v_owner := v_row ->> 'owner_id'/i,
		);
		expect(workspaceIndex).toBeGreaterThanOrEqual(0);
		expect(ownerFallbackIndex).toBeGreaterThan(workspaceIndex);
		expect(guardBlock).not.toMatch(
			/v_owner := v_row ->> 'owner_id';\s*if v_owner is null/i,
		);
		// UPDATE/DELETE must judge the row that already exists, never NEW.
		expect(guardBlock).toMatch(
			/when tg_op = 'INSERT' then to_jsonb\(new\)\s+else to_jsonb\(old\)/i,
		);
		// A member must not be able to rewrite the workspace owner (which
		// would let them point it at an internal/paying account).
		expect(guardBlock).toMatch(
			/tg_table_name = 'workspaces'[\s\S]*?is distinct from app\.current_user_id\(\)/i,
		);
		expect(guardBlock).toMatch(/errcode = 'PT403'/i);
		expect(guardBlock).toContain("ACCOUNT_READ_ONLY");
		expect(guardBlock).toContain(
			"Your free trial has ended. Upgrade to keep editing.",
		);
		// internal / active / trial allowances
		expect(guardBlock).toMatch(/status = 'internal'/i);
		expect(guardBlock).toMatch(/paid_until > now\(\)/i);
		expect(guardBlock).toMatch(/trial_ends_at > now\(\)/i);
		// fail-open only when no row exists (transient pre-backfill)
		expect(guardBlock).toMatch(/if not found then/i);
	});

	it("attaches the guard to exactly the approved table/operation list", () => {
		for (const [table, ops] of Object.entries(EXPECTED_GUARDS)) {
			for (const op of ops) {
				expect(
					targetAttached(table, op),
					`${table} should be guarded on ${op}`,
				).toBe(true);
			}
		}

		const listed = [
			...triggerTargets.matchAll(/\('([a-z_]+)', '(insert|update|delete)'\)/g),
		].map((match) => match[1]);
		expect([...new Set(listed)].sort()).toEqual(
			Object.keys(EXPECTED_GUARDS).sort(),
		);
	});

	it("guards workspaces UPDATE/DELETE but not INSERT", () => {
		expect(targetAttached("workspaces", "update")).toBe(true);
		expect(targetAttached("workspaces", "delete")).toBe(true);
		expect(targetAttached("workspaces", "insert")).toBe(false);
	});

	it("does not guard the exempt paths", () => {
		for (const table of [
			"active_workspaces",
			"invoice_exports",
			"account_entitlements",
			"audit_logs",
			"job_runs",
		]) {
			expect(triggerTargets).not.toContain(`'${table}'`);
		}
		expect(triggerTargets).not.toContain("public_rate_limit_windows");
	});

	it("keeps invoice_exports and workspace switching explicitly documented as exempt", () => {
		expect(upSql).toMatch(/invoice_exports/);
		expect(upSql).toMatch(/active_workspaces/);
		expect(upSql).toMatch(/workspaces INSERT/);
	});

	it("grants fulfilment monotonic and internal-preserving", () => {
		const rpcBlock =
			upBody.match(
				/create or replace function public\.grant_plan_entitlement\([\s\S]*?end;\s*\$\$;/i,
			)?.[0] ?? "";
		expect(rpcBlock).toMatch(/security definer/i);
		expect(rpcBlock).toMatch(/set search_path = public, pg_temp/i);
		expect(rpcBlock).toMatch(/on conflict \(owner_id\) do update/i);
		expect(rpcBlock).toMatch(/when e\.status = 'internal' then e\.status/i);
		expect(rpcBlock).toMatch(/when e\.status = 'internal' then e\.plan/i);
		expect(rpcBlock).toMatch(
			/greatest\(\s*coalesce\(e\.paid_until, excluded\.paid_until\),\s*excluded\.paid_until\s*\)/i,
		);
		expect(upBody).toMatch(
			/revoke all on function public\.grant_plan_entitlement\(text, text, timestamptz\) from public, anon, authenticated/i,
		);
		expect(upBody).toMatch(
			/grant execute on function public\.grant_plan_entitlement\(text, text, timestamptz\) to service_role/i,
		);
	});

	it("adds only the renewal-sweep index it actually queries", () => {
		expect(upBody).toMatch(
			/create index account_entitlements_renewal_sweep_idx\s+on public\.account_entitlements \(status, paid_until\)/i,
		);
		expect(upBody.match(/create (unique )?index/gi) ?? []).toHaveLength(1);
	});

	it("lists due renewals through a bounded service-role RPC", () => {
		const rpcBlock =
			upBody.match(
				/create or replace function public\.list_due_renewals\([\s\S]*?\$\$;/i,
			)?.[0] ?? "";
		expect(rpcBlock).toMatch(/security definer/i);
		expect(rpcBlock).toMatch(
			/join better_auth\."user" u on u\.id = e\.owner_id/i,
		);
		expect(rpcBlock).toMatch(/renewal_reminder_sent_for < e\.paid_until/i);
		expect(rpcBlock).toMatch(
			/limit least\(greatest\(coalesce\(p_limit, 10\), 1\), 50\)/i,
		);
		expect(rpcBlock).toMatch(
			/days => least\(greatest\(coalesce\(p_days, 7\), 1\), 30\)/i,
		);
		expect(upBody).toMatch(
			/revoke all on function public\.list_due_renewals\(integer, integer\) from public, anon, authenticated/i,
		);
		expect(upBody).toMatch(
			/grant execute on function public\.list_due_renewals\(integer, integer\) to service_role/i,
		);
	});

	it("is reversible: the down section drops every object it creates", () => {
		expect(downIndex).toBeGreaterThan(-1);
		expect(downSql).toMatch(
			/drop trigger if exists workspaces_seed_account_entitlement on public\.workspaces/i,
		);
		expect(downSql).toMatch(
			/drop trigger if exists account_write_guard_invoices_insert on public\.invoices/i,
		);
		expect(downSql).toMatch(
			/drop function if exists app\.assert_account_can_write\(\)/i,
		);
		expect(downSql).toMatch(
			/drop function if exists app\.seed_account_entitlement\(\)/i,
		);
		expect(downSql).toMatch(
			/drop function if exists app\.is_internal_owner\(text\)/i,
		);
		expect(downSql).toMatch(
			/drop function if exists public\.grant_plan_entitlement\(text, text, timestamptz\)/i,
		);
		expect(downSql).toMatch(
			/drop function if exists public\.list_due_renewals\(integer, integer\)/i,
		);
		expect(downSql).toMatch(
			/drop table if exists public\.account_entitlements/i,
		);
		expect(downSql).toMatch(/drop type if exists public\.entitlement_status/i);

		const executableDown = downSql
			.split("\n")
			.filter((line) => line.trim().length > 0)
			.filter((line) => !line.trim().startsWith("--"));
		expect(executableDown).toEqual([]);
	});
});

/**
 * M1 — the tier constraint (authored, not applied).
 *
 * The plan set is a contract between the pure capability model and the
 * database: `null` plus `free`, `starter` and `pro`. The migration must inspect
 * before constraining, never rewrite a row, and reverse with a comment-only
 * drop.
 */
const tiersSql = readFileSync(
	fileURLToPath(
		new URL(
			"../../../supabase/migrations/20261204000000_account_entitlement_tiers.sql",
			import.meta.url,
		),
	),
	"utf8",
);

const tiersDownIndex = tiersSql.indexOf("-- down");
const tiersUpSql =
	tiersDownIndex === -1 ? tiersSql : tiersSql.slice(0, tiersDownIndex);
const tiersDownSql =
	tiersDownIndex === -1 ? "" : tiersSql.slice(tiersDownIndex);
const tiersUpBody = tiersUpSql
	.split("\n")
	.filter((line) => !line.trimStart().startsWith("--"))
	.join("\n");

describe("account entitlement tiers migration", () => {
	it("inspects for unmodelled plan values before constraining", () => {
		expect(tiersUpBody).toMatch(
			/select string_agg\(distinct plan, ', ' order by plan\)/i,
		);
		expect(tiersUpBody).toMatch(
			/where plan is not null[\s\S]*?and plan not in \('free', 'starter', 'pro'\)/i,
		);
		expect(tiersUpBody).toMatch(/raise exception/i);
		expect(tiersUpBody).toMatch(/errcode = '23514'/i);
		// The inspection guard runs before the ALTER, so a bad value fails with
		// the readable message rather than a generic constraint violation.
		expect(tiersUpBody.search(/raise exception/i)).toBeLessThan(
			tiersUpBody.search(/alter table public\.account_entitlements/i),
		);
	});

	it("admits null plus exactly free, starter and pro", () => {
		expect(tiersUpBody).toMatch(
			/add constraint account_entitlements_plan_known[\s\S]*?check \(plan is null or plan in \('free', 'starter', 'pro'\)\)/i,
		);
		expect(
			tiersUpBody.match(/account_entitlements_plan_known/gi) ?? [],
		).toHaveLength(1);
	});

	it("preserves every existing row and paid period", () => {
		// No data rewrite: no INSERT/UPDATE/DELETE and no column change.
		expect(tiersUpBody).not.toMatch(/\b(insert|update|delete)\b/i);
		expect(tiersUpBody).not.toMatch(/alter column/i);
		expect(tiersUpBody).not.toMatch(/drop constraint/i);
		expect(tiersUpBody).not.toMatch(/paid_until\s*=/i);
	});

	it("does not touch RLS, grants, triggers or the fulfilment RPC", () => {
		expect(tiersUpBody).not.toMatch(/row level security/i);
		expect(tiersUpBody).not.toMatch(/\bgrant\b|\brevoke\b/i);
		expect(tiersUpBody).not.toMatch(/create (or replace )?function/i);
		expect(tiersUpBody).not.toMatch(/create trigger/i);
	});

	it("is reversible with a comment-only drop", () => {
		expect(tiersDownIndex).toBeGreaterThan(-1);
		expect(tiersDownSql).toMatch(
			/drop constraint if exists account_entitlements_plan_known/i,
		);
		const executableDown = tiersDownSql
			.split("\n")
			.filter((line) => line.trim().length > 0)
			.filter((line) => !line.trim().startsWith("--"));
		expect(executableDown).toEqual([]);
	});
});
