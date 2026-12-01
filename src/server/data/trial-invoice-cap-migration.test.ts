import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Trial invoice ceiling — migration contract.
 *
 * Applied to the linked project on 2026-12-01. Follows
 * `20261127000000_account_entitlements.sql` with two policy changes: a
 * per-owner issued-invoice ceiling folded into the write guard, and a single
 * allow/deny helper the reminder sweep agrees on. These checks lock the
 * invariants without connecting to a database; the WP-1 guard test keeps
 * asserting the ORIGINAL file, which is a historical record and is never
 * edited.
 */

const sql = readFileSync(
	fileURLToPath(
		new URL(
			"../../../supabase/migrations/20261201000000_trial_invoice_cap.sql",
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

describe("trial invoice cap migration", () => {
	it("publishes the ceiling as one immutable function", () => {
		const capBlock =
			upBody.match(
				/create or replace function app\.trial_invoice_cap\(\)[\s\S]*?\$\$;/i,
			)?.[0] ?? "";
		expect(capBlock).toMatch(/returns integer/i);
		expect(capBlock).toMatch(/language sql/i);
		expect(capBlock).toMatch(/immutable/i);
		expect(capBlock).toMatch(/select 10;/i);
		// Not callable by anyone but the guard/helpers.
		expect(upBody).toMatch(
			/revoke all on function app\.trial_invoice_cap\(\) from public, anon, authenticated/i,
		);
	});

	it("counts standard, non-draft, non-canceled invoices per owner", () => {
		const countBlock =
			upBody.match(
				/create or replace function app\.owner_issued_invoice_count\(p_owner text\)[\s\S]*?\$\$;/i,
			)?.[0] ?? "";
		expect(countBlock).toMatch(/security definer/i);
		expect(countBlock).toMatch(/set search_path = public, pg_temp/i);
		expect(countBlock).toMatch(
			/from public\.invoices i\s+join public\.workspaces w on w\.id = i\.workspace_id/i,
		);
		expect(countBlock).toMatch(/where w\.owner_id = p_owner/i);
		expect(countBlock).toMatch(
			/i\.document_type = 'standard'::public\.invoice_document_type/i,
		);
		// Pro-forma quotes do not consume a slot.
		expect(countBlock).not.toMatch(/document_type in \(/i);
		expect(countBlock).toMatch(
			/i\.status not in \(\s*'draft'::public\.invoice_status,\s*'canceled'::public\.invoice_status\s*\)/i,
		);
		expect(upBody).toMatch(
			/revoke all on function app\.owner_issued_invoice_count\(text\) from public, anon, authenticated/i,
		);
	});

	it("states the one allow/deny rule the guard and the sweep agree on", () => {
		const writableBlock =
			upBody.match(
				/create or replace function app\.owner_is_writable\(p_owner text\)[\s\S]*?\$\$;/i,
			)?.[0] ?? "";
		expect(writableBlock).toMatch(/security definer/i);
		expect(writableBlock).toMatch(/set search_path = public, pg_temp/i);
		// internal → true
		expect(writableBlock).toMatch(/when e\.status = 'internal' then true/i);
		// active + unexpired period → true (a NULL period must NOT pass)
		expect(writableBlock).toMatch(
			/when e\.status = 'active'\s+and e\.paid_until is not null\s+and e\.paid_until > now\(\) then true/i,
		);
		// trial + clock open + under the ceiling → true
		expect(writableBlock).toMatch(
			/when e\.status = 'trial'\s+and e\.trial_ends_at > now\(\)\s+and app\.owner_issued_invoice_count\(e\.owner_id\) < app\.trial_invoice_cap\(\)\s+then true/i,
		);
		// everything else false
		expect(writableBlock).toMatch(/else false/i);
		// fail open ONLY when no row exists: `coalesce(<row>, true)`.
		expect(writableBlock).toMatch(/select coalesce\([\s\S]*?\),\s*true\s*\);/i);
		expect(upSql).toMatch(/No entitlement row: fail open/i);
		expect(upBody).toMatch(
			/revoke all on function app\.owner_is_writable\(text\) from public, anon, authenticated/i,
		);
	});

	it("carries the WP-1 guard forward and adds the ceiling error", () => {
		const guardBlock =
			upBody.match(
				/create or replace function app\.assert_account_can_write\(\)[\s\S]*?end;\s*\$\$;/i,
			)?.[0] ?? "";
		expect(guardBlock).toMatch(/security definer/i);
		expect(guardBlock).toMatch(/set search_path = public, pg_temp/i);
		// Only the authenticated role is gated.
		expect(guardBlock).toMatch(
			/coalesce\(auth\.role\(\), ''\) <> 'authenticated'/i,
		);
		// The workspace owner is resolved BEFORE the row's own owner_id.
		const workspaceIndex = guardBlock.search(
			/if v_row ->> 'workspace_id' is not null/i,
		);
		const ownerFallbackIndex = guardBlock.search(
			/if v_owner is null then\s+v_owner := v_row ->> 'owner_id'/i,
		);
		expect(workspaceIndex).toBeGreaterThanOrEqual(0);
		expect(ownerFallbackIndex).toBeGreaterThan(workspaceIndex);
		// UPDATE/DELETE judge the row that already exists.
		expect(guardBlock).toMatch(
			/when tg_op = 'INSERT' then to_jsonb\(new\)\s+else to_jsonb\(old\)/i,
		);
		// The workspace-owner transfer check is preserved.
		expect(guardBlock).toMatch(
			/tg_table_name = 'workspaces'[\s\S]*?is distinct from app\.current_user_id\(\)/i,
		);
		// The decision is delegated to the shared helper.
		expect(guardBlock).toMatch(/if app\.owner_is_writable\(v_owner\) then/i);
		// The ceiling gets its own error, and only for a live trial.
		expect(guardBlock).toContain("TRIAL_INVOICE_LIMIT_REACHED");
		expect(guardBlock).toMatch(
			/e\.status = 'trial'\s+and e\.trial_ends_at > now\(\)/i,
		);
		expect(guardBlock).toContain("ACCOUNT_READ_ONLY");
		expect(guardBlock).toMatch(/errcode = 'PT403'/i);
		// A gated write with no tenant anchor is not blocked.
		expect(guardBlock).toMatch(
			/if v_owner is null then\s+return coalesce\(new, old\);/i,
		);
		// Replaces in place, so the WP-1 triggers stay attached.
		expect(upBody).toMatch(
			/create or replace function app\.assert_account_can_write\(\)/i,
		);
		expect(upBody).not.toMatch(/drop trigger .*account_write_guard/i);
	});

	it("exposes only the caller's own count to authenticated users", () => {
		const rpcBlock =
			upBody.match(
				/create or replace function public\.current_owner_issued_invoice_count\(\)[\s\S]*?\$\$;/i,
			)?.[0] ?? "";
		expect(rpcBlock).toMatch(/security definer/i);
		expect(rpcBlock).toMatch(
			/select app\.owner_issued_invoice_count\(app\.current_user_id\(\)\)/i,
		);
		expect(upBody).toMatch(
			/revoke all on function public\.current_owner_issued_invoice_count\(\) from public, anon/i,
		);
		expect(upBody).toMatch(
			/grant execute on function public\.current_owner_issued_invoice_count\(\) to authenticated/i,
		);
	});

	it("is reversible: the down section is documented, executable-free SQL", () => {
		expect(downIndex).toBeGreaterThan(-1);
		expect(downSql).toMatch(
			/drop function if exists public\.current_owner_issued_invoice_count\(\)/i,
		);
		expect(downSql).toMatch(
			/drop function if exists app\.owner_is_writable\(text\)/i,
		);
		expect(downSql).toMatch(
			/drop function if exists app\.owner_issued_invoice_count\(text\)/i,
		);
		expect(downSql).toMatch(
			/drop function if exists app\.trial_invoice_cap\(\)/i,
		);
		// The rollback is prose: nothing here runs automatically.
		const executableDown = downSql
			.split("\n")
			.filter((line) => line.trim().length > 0)
			.filter((line) => !line.trim().startsWith("--"));
		expect(executableDown).toEqual([]);
	});
});
