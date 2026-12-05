import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { INVOICE_GRACE_DELETE_WINDOW_MS } from "#/features/invoices/versions";

/**
 * M3 — versioned corrections and grace delete: migration contract.
 *
 * Authored, NOT applied to the linked project (AGENTS.md §13.5). These checks
 * pin the schema, the RLS posture, the two transaction-local guard flags, the
 * one grace-window value and the reversible down section. They do not connect
 * to a database: the SQL is parsed as text, exactly like the other migration
 * contract suites. Running the real DDL requires `supabase db reset` on a
 * scratch database, which is deliberately out of scope for a lane.
 */

const sql = readFileSync(
	fileURLToPath(
		new URL(
			"../../../supabase/migrations/20261204000001_invoice_versions.sql",
			import.meta.url,
		),
	),
	"utf8",
);

const downIndex = sql.indexOf("-- down (reversible)");
const upSql = downIndex === -1 ? sql : sql.slice(0, downIndex);
const downSql = downIndex === -1 ? "" : sql.slice(downIndex);

/** Executable SQL only: the file documents itself in `--` prose. */
const upBody = upSql
	.split("\n")
	.filter((line) => !line.trimStart().startsWith("--"))
	.join("\n");

function functionBody(name: string) {
	const match = upBody.match(
		new RegExp(`create or replace function ${name}\\([\\s\\S]*?\\$\\$;`, "i"),
	);
	return match?.[0] ?? "";
}

describe("invoice versions migration", () => {
	it("adds version bookkeeping without rewriting existing invoices", () => {
		expect(upBody).toMatch(
			/add column if not exists current_version integer not null default 1/i,
		);
		expect(upBody).toMatch(
			/add column if not exists corrected_at timestamptz null/i,
		);
		expect(upBody).toMatch(/check \(current_version >= 1\)/i);
		// No data write of its own: the migration only adds schema (the only
		// `update public.invoices` lives inside the correction RPC body).
		expect(upBody.slice(0, upBody.indexOf("create table"))).not.toMatch(
			/update public\.invoices/i,
		);
	});

	it("creates an immutable per-invoice version table", () => {
		expect(upBody).toMatch(
			/create table if not exists public\.invoice_versions/i,
		);
		expect(upBody).toMatch(
			/invoice_id uuid not null references public\.invoices \(id\) on delete cascade/i,
		);
		expect(upBody).toMatch(
			/workspace_id uuid not null references public\.workspaces \(id\) on delete cascade/i,
		);
		expect(upBody).toMatch(/document jsonb not null/i);
		expect(upBody).toMatch(
			/reason text not null check \(btrim\(reason\) <> ''\)/i,
		);
		expect(upBody).toMatch(/actor_id text not null/i);
		expect(upBody).toMatch(
			/actor_type text not null check \(actor_type in \('user', 'system'\)\)/i,
		);
		expect(upBody).toMatch(/created_at timestamptz not null default now\(\)/i);
		expect(upBody).toMatch(
			/constraint invoice_versions_invoice_version_unique unique \(invoice_id, version\)/i,
		);
	});

	it("enables RLS and exposes versions only to workspace members", () => {
		expect(upBody).toMatch(
			/alter table public\.invoice_versions enable row level security/i,
		);
		expect(upBody).toMatch(
			/revoke all on table public\.invoice_versions from public, anon, authenticated/i,
		);
		expect(upBody).toMatch(
			/grant select on table public\.invoice_versions to authenticated/i,
		);
		expect(upBody).toMatch(
			/create policy invoice_versions_member_select[\s\S]*?using \(app\.is_workspace_member\(workspace_id\)\)/i,
		);
		// No INSERT/UPDATE/DELETE policy: writes come only from the definer RPC
		// and the FK cascade.
		expect(upBody).not.toMatch(
			/create policy invoice_versions_(insert|update|delete)/i,
		);
	});

	it("makes a stored version immutable but lets the invoice cascade delete it", () => {
		const guard = functionBody("public\\.invoice_versions_immutable");
		expect(guard).toMatch(/if tg_op = 'UPDATE' then/i);
		expect(guard).toMatch(/pg_trigger_depth\(\) <= 1/i);
		expect(upBody).toMatch(
			/before update or delete on public\.invoice_versions/i,
		);
	});

	it("passes the C2/C3 guards only through a transaction-local flag", () => {
		const updateGuard = functionBody("public\\.invoices_issued_guard_update");
		expect(updateGuard).toMatch(
			/current_setting\('invoicly\.invoice_correction', true\) = '1'/i,
		);
		// The bookkeeping columns stay immutable outside the correction RPC.
		expect(updateGuard).toMatch(/'current_version'/i);
		expect(updateGuard).toMatch(/'corrected_at'/i);
		// The original guard body is carried forward.
		expect(updateGuard).toMatch(/payment_amount cannot decrease/i);
		expect(updateGuard).toMatch(
			/invoices_issued_guard_update|invoice % is immutable/i,
		);

		const deleteGuard = functionBody("public\\.invoices_issued_guard_delete");
		expect(deleteGuard).toMatch(
			/current_setting\('invoicly\.invoice_grace_delete', true\) is distinct from '1'/i,
		);
		expect(deleteGuard).toMatch(/pg_trigger_depth\(\) <= 1/i);
	});

	it("owns the grace window in one SQL function matching the TS constant", () => {
		const window = functionBody("app\\.invoice_grace_delete_window");
		expect(window).toMatch(/returns interval/i);
		expect(window).toMatch(/immutable/i);
		const hours = Number(/interval '(\d+) hours'/i.exec(window)?.[1]);
		expect(hours).toBeGreaterThan(0);
		expect(hours * 60 * 60 * 1000).toBe(INVOICE_GRACE_DELETE_WINDOW_MS);
	});

	it("refuses a viewer: membership alone is not enough (H1)", () => {
		// The shared role helper is defined once and required by both RPCs.
		expect(upBody).toMatch(
			/create or replace function app\.can_write_workspace\(ws uuid\)/i,
		);
		const helper = functionBody("app\\.can_write_workspace");
		expect(helper).toMatch(/security definer/i);
		expect(helper).toMatch(/membership\.role in \('owner', 'member'\)/i);
		expect(upBody).toMatch(
			/revoke all on function app\.can_write_workspace\(uuid\) from public, anon, authenticated/i,
		);

		const correct = functionBody("public\\.correct_invoice");
		expect(correct).toMatch(
			/app\.can_write_workspace\(v_invoice\.workspace_id\)/i,
		);
		const grace = functionBody("public\\.grace_delete_invoice");
		expect(grace).toMatch(
			/app\.can_write_workspace\(v_invoice\.workspace_id\)/i,
		);
	});

	it("corrects in one definer transaction that snapshots both versions", () => {
		const correct = functionBody("public\\.correct_invoice");
		expect(correct).toMatch(/security definer/i);
		expect(correct).toMatch(/set search_path = public, pg_temp/i);
		expect(correct).toMatch(/for update/i);
		expect(correct).toMatch(
			/app\.is_workspace_member\(v_invoice\.workspace_id\)/i,
		);
		expect(correct).toMatch(
			/app\.can_write_workspace\(v_invoice\.workspace_id\)/i,
		);
		expect(correct).toMatch(/ROLE_FORBIDDEN/i);
		expect(correct).toMatch(/public\.invoice_is_issued\(v_invoice\)/i);
		// Old version is the locked row itself (money copied verbatim).
		expect(correct).toMatch(/to_jsonb\(v_invoice\)/i);
		expect(correct).toMatch(/v_new_version := v_version \+ 1/i);
		expect(correct).toMatch(/current_version = v_new_version/i);
		expect(correct).toMatch(/corrected_at = now\(\)/i);
		// The number, currency, tenant and customer link are not writable.
		expect(correct).not.toMatch(/invoice_number = /i);
		expect(correct).not.toMatch(/currency = /i);
		expect(correct).not.toMatch(/workspace_id = /i);
		expect(correct).not.toMatch(/customer_id = /i);
		expect(correct).toMatch(/insert into public\.invoice_versions/i);
		expect(upBody).toMatch(
			/revoke all on function public\.correct_invoice\(uuid, text, jsonb\)/i,
		);
		expect(upBody).toMatch(
			/grant execute on function public\.correct_invoice\(uuid, text, jsonb\)\s+to authenticated, service_role/i,
		);
	});

	it("grace-deletes only a never-delivered, unpaid issued invoice inside the window", () => {
		const grace = functionBody("public\\.grace_delete_invoice");
		expect(grace).toMatch(/security definer/i);
		expect(grace).toMatch(/for update/i);
		expect(grace).toMatch(
			/app\.is_workspace_member\(v_invoice\.workspace_id\)/i,
		);
		expect(grace).toMatch(
			/app\.can_write_workspace\(v_invoice\.workspace_id\)/i,
		);
		expect(grace).toMatch(/ROLE_FORBIDDEN/i);
		expect(grace).toMatch(/public\.invoice_is_issued\(v_invoice\)/i);
		expect(grace).toMatch(/from public\.invoice_delivery_events/i);
		expect(grace).toMatch(/from public\.payment_transactions/i);
		expect(grace).toMatch(/from public\.payment_charges/i);
		expect(grace).toMatch(/app\.invoice_grace_delete_window\(\)/i);
		expect(grace).toMatch(/INVOICE_DELETE_WINDOW_EXPIRED/i);
		expect(grace).toMatch(
			/set_config\('invoicly\.invoice_grace_delete', '1', true\)/i,
		);
		expect(grace).toMatch(
			/delete from public\.invoices where id = v_invoice\.id/i,
		);
		// Audit history lives in another table and is never touched here.
		expect(grace).not.toMatch(/invoice_audit_log/i);
	});

	it("exposes only the current version on the public RPC", () => {
		const share = functionBody("public\\.public_invoice_by_token");
		expect(share).toMatch(/'current_version', i\.current_version/i);
		expect(share).toMatch(/'corrected_at', i\.corrected_at/i);
		// Superseded documents are never selected by the public RPC.
		expect(share).not.toMatch(/invoice_versions/i);
		expect(upBody).toMatch(
			/revoke execute on function public\.public_invoice_by_token\(text\)\s+from public, anon, authenticated/i,
		);
	});

	it("gives a correction its own audit action", () => {
		expect(upBody).toMatch(/invoice\.correct/);
		expect(upBody).toMatch(
			/alter table public\.invoice_audit_log[\s\S]*?drop constraint if exists invoice_audit_log_action_check/i,
		);
	});

	it("is reversible: the down section is documented, executable-free SQL", () => {
		expect(downIndex).toBeGreaterThan(-1);
		expect(downSql).toMatch(/drop table if exists public\.invoice_versions/i);
		expect(downSql).toMatch(
			/drop function if exists public\.grace_delete_invoice\(uuid\)/i,
		);
		expect(downSql).toMatch(
			/drop function if exists public\.correct_invoice\(uuid, text, jsonb\)/i,
		);
		expect(downSql).toMatch(
			/drop function if exists app\.invoice_grace_delete_window\(\)/i,
		);
		expect(downSql).toMatch(
			/drop function if exists app\.can_write_workspace\(uuid\)/i,
		);
		expect(downSql).toMatch(/drop column if exists current_version/i);
		const executableDown = downSql
			.split("\n")
			.filter((line) => line.trim().length > 0)
			.filter((line) => !line.trim().startsWith("--"));
		expect(executableDown).toEqual([]);
	});
});
