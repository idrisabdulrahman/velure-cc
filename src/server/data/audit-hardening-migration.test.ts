import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * W7 / F1 — audit hardening migration contract.
 *
 * Authored, NOT applied to the linked project (AGENTS.md §13.5). These checks
 * pin the database/tenancy/security fixes of the 2026-12-06 audit
 * (docs/DECISIONS.md): the pipeline account guard (H-2), the workspace
 * owner-only guard (H-3), the pipeline same-workspace pins (DB M-2), the
 * invoice_versions TRUNCATE protection (DB M-1) and the three low items. The
 * SQL is parsed as text like the other migration contract suites; running the
 * real DDL requires `supabase db reset` on a scratch database.
 */

const sql = readFileSync(
	fileURLToPath(
		new URL(
			"../../../supabase/migrations/20261206000001_audit_hardening.sql",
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

function policyBody(name: string) {
	const match = upBody.match(
		new RegExp(
			`create policy ${name}[\\s\\S]*?with check \\(([\\s\\S]*?)\\);\\s*(?=drop|create|grant|revoke|--|$)`,
			"i",
		),
	);
	return match?.[0] ?? "";
}

describe("audit hardening migration — H-2 pipeline write guard", () => {
	it("attaches the account guard BEFORE INSERT/UPDATE to both pipeline tables", () => {
		for (const [table, tableName] of [
			["pipeline_stages", "pipeline_stages"],
			["opportunities", "opportunities"],
		] as const) {
			for (const op of ["insert", "update"] as const) {
				const trigger = new RegExp(
					`create trigger account_write_guard_${table}_${op}\\s+before ${op} on public\\.${tableName}\\s+for each row execute function app\\.assert_account_can_write\\(\\)`,
					"i",
				);
				expect(upBody, `${table}.${op}`).toMatch(trigger);
				expect(upBody).toMatch(
					new RegExp(
						`drop trigger if exists account_write_guard_${table}_${op} on public\\.${tableName}`,
						"i",
					),
				);
			}
		}
	});

	it("does not attach a DELETE guard: neither table has a DELETE path", () => {
		expect(upBody).not.toMatch(
			/account_write_guard_(pipeline_stages|opportunities)_delete/i,
		);
	});
});

describe("audit hardening migration — H-3 workspace owner guard", () => {
	it("is a BEFORE UPDATE trigger on workspaces", () => {
		expect(upBody).toMatch(
			/create trigger workspaces_owner_columns_guard\s+before update on public\.workspaces\s+for each row execute function public\.workspaces_owner_columns_guard\(\)/i,
		);
	});

	it("gates only the authenticated role and lets the owner change anything", () => {
		const guard = functionBody("public\\.workspaces_owner_columns_guard");
		expect(guard).toMatch(/security definer/i);
		expect(guard).toMatch(/set search_path = public, pg_temp/i);
		expect(guard).toMatch(/coalesce\(auth\.role\(\), ''\) <> 'authenticated'/i);
		expect(guard).toMatch(/if old\.owner_id = app\.current_user_id\(\) then/i);
	});

	it("refuses a non-owner ownership transfer and owner-only column change", () => {
		const guard = functionBody("public\\.workspaces_owner_columns_guard");
		expect(guard).toMatch(/new\.owner_id is distinct from old\.owner_id/i);
		expect(guard).toMatch(/WORKSPACE_OWNER_CHANGE_FORBIDDEN/);
		expect(guard).toMatch(
			/owner_only_columns constant text\[\] := array\['ai_drafting_opt_in'\]/i,
		);
		expect(guard).toMatch(
			/to_jsonb\(new\) ->> col is distinct from to_jsonb\(old\) ->> col/i,
		);
		expect(guard).toMatch(/WORKSPACE_OWNER_COLUMN_FORBIDDEN/);
		expect(upBody).toMatch(
			/revoke all on function public\.workspaces_owner_columns_guard\(\)\s+from public, anon, authenticated/i,
		);
	});

	it("keeps the workspaces UPDATE policy member-admitting (legitimate settings write)", () => {
		// The guard is column-level; the migration must not drop/replace the
		// workspaces_update policy (a member legitimately saves settings).
		expect(upBody).not.toMatch(/drop policy if exists workspaces_update/i);
		expect(upBody).not.toMatch(/create policy workspaces_update/i);
	});
});

describe("audit hardening migration — DB M-2 pipeline same-workspace pins", () => {
	it("recreates both opportunity policies", () => {
		expect(upBody).toMatch(
			/drop policy if exists opportunities_insert on public\.opportunities/i,
		);
		expect(upBody).toMatch(
			/drop policy if exists opportunities_update on public\.opportunities/i,
		);
		expect(upBody).toMatch(/create policy opportunities_insert/i);
		expect(upBody).toMatch(/create policy opportunities_update/i);
	});

	it("keeps the client and stage same-workspace pins", () => {
		const insert = policyBody("opportunities_insert");
		expect(insert).toMatch(
			/from public\.clients c\s+where c\.id = public\.opportunities\.client_id\s+and c\.workspace_id = public\.opportunities\.workspace_id/i,
		);
		expect(insert).toMatch(
			/from public\.pipeline_stages s\s+where s\.id = public\.opportunities\.stage_id\s+and s\.workspace_id = public\.opportunities\.workspace_id/i,
		);
	});

	it("pins owner_id to a workspace member and converted_invoice_id to the same workspace", () => {
		for (const policy of ["opportunities_insert", "opportunities_update"]) {
			const body = policyBody(policy);
			expect(body, policy).toMatch(
				/from public\.workspace_members o\s+where o\.workspace_id = public\.opportunities\.workspace_id\s+and o\.user_id = public\.opportunities\.owner_id/i,
			);
			expect(body, policy).toMatch(
				/from public\.invoices i\s+where i\.id = public\.opportunities\.converted_invoice_id\s+and i\.workspace_id = public\.opportunities\.workspace_id/i,
			);
		}
	});
});

describe("audit hardening migration — DB M-1 invoice_versions TRUNCATE", () => {
	it("revokes every service_role grant and grants back only select/insert", () => {
		expect(upBody).toMatch(
			/revoke all on table public\.invoice_versions from service_role/i,
		);
		expect(upBody).toMatch(
			/grant select, insert on table public\.invoice_versions to service_role/i,
		);
	});

	it("adds a BEFORE TRUNCATE statement guard for every role", () => {
		expect(upBody).toMatch(
			/create trigger invoice_versions_block_truncate\s+before truncate on public\.invoice_versions\s+for each statement\s+execute function public\.invoice_versions_block_truncate\(\)/i,
		);
		const guard = functionBody("public\\.invoice_versions_block_truncate");
		expect(guard).toMatch(/raise exception/i);
		expect(guard).toMatch(/errcode = 'insufficient_privilege'/i);
		// Unconditional: a cascade is a DELETE, never a TRUNCATE.
		expect(guard).not.toMatch(/pg_trigger_depth/i);
	});
});

describe("audit hardening migration — low items", () => {
	it("adds the opportunities.converted_invoice_id FK index", () => {
		expect(upBody).toMatch(
			/create index if not exists opportunities_converted_invoice_idx\s+on public\.opportunities \(converted_invoice_id\)/i,
		);
	});

	it("revokes the pipeline seed trigger function from PUBLIC", () => {
		expect(upBody).toMatch(
			/revoke all on function public\.seed_workspace_pipeline_stages\(\)\s+from public, anon, authenticated/i,
		);
	});

	it("never returns a revoked token and clears the revocation on a fresh mint", () => {
		const mint = functionBody("public\\.mint_invoice_token");
		expect(mint).toMatch(/security definer/i);
		expect(mint).toMatch(
			/if v_invoice\.token is not null\s+and btrim\(v_invoice\.token\) <> ''\s+and v_invoice\.token_revoked_at is null/i,
		);
		expect(mint).toMatch(/set token = v_token,\s+token_revoked_at = null/i);
		// The role + capability gates are carried forward.
		expect(mint).toMatch(
			/app\.can_write_workspace\(v_invoice\.workspace_id\)/i,
		);
		expect(mint).toMatch(/app\.owner_has_delivery\(v_owner\)/i);
	});
});

describe("audit hardening migration — reversible", () => {
	it("documents a down section that restores every touched object", () => {
		expect(downIndex).toBeGreaterThan(-1);
		for (const needle of [
			/drop trigger if exists invoice_versions_block_truncate/i,
			/drop function if exists public\.invoice_versions_block_truncate\(\)/i,
			/grant all on table public\.invoice_versions to service_role/i,
			/drop trigger if exists account_write_guard_opportunities_update/i,
			/drop trigger if exists account_write_guard_opportunities_insert/i,
			/drop trigger if exists account_write_guard_pipeline_stages_update/i,
			/drop trigger if exists account_write_guard_pipeline_stages_insert/i,
			/drop trigger if exists workspaces_owner_columns_guard/i,
			/drop function if exists public\.workspaces_owner_columns_guard\(\)/i,
			/drop index if exists public\.opportunities_converted_invoice_idx/i,
			/grant execute on function public\.seed_workspace_pipeline_stages\(\) to public/i,
		]) {
			expect(downSql).toMatch(needle);
		}
		const executableDown = downSql
			.split("\n")
			.filter((line) => line.trim().length > 0)
			.filter((line) => !line.trim().startsWith("--"));
		expect(executableDown).toEqual([]);
	});
});
