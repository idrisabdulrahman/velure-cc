import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * F4a — audit-hardening follow-up migration contract.
 *
 * Authored, NOT applied to the linked project (AGENTS.md §13.5). These checks
 * pin the database/security follow-ups the 2026-12-06 re-audit named
 * (docs/DECISIONS.md, "Re-audit: W7 fixes hold; follow-ups opened as F4"):
 * the every-role `opportunities` tenancy trigger (DB H-1 / Security M-2), the
 * workspace-creation seed exemption (DB M-1), the missing FK indexes (DB M-2)
 * and the PUBLIC revoke on the TRUNCATE guard (Security L1). The SQL is parsed
 * as text like the other migration contract suites; running the real DDL
 * requires `supabase db reset` on a scratch database.
 */

function readMigration(relPath: string) {
	return readFileSync(
		fileURLToPath(
			new URL(`../../../supabase/migrations/${relPath}`, import.meta.url),
		),
		"utf8",
	);
}

const sql = readMigration("20261206000002_audit_hardening_followup.sql");

const downIndex = sql.indexOf("-- down (reversible)");
const upSql = downIndex === -1 ? sql : sql.slice(0, downIndex);
const downSql = downIndex === -1 ? "" : sql.slice(downIndex);

/** Executable SQL only: the file documents itself in `--` prose. */
const upBody = upSql
	.split("\n")
	.filter((line) => !line.trimStart().startsWith("--"))
	.join("\n");

function functionBody(name: string, source = upBody) {
	const match = source.match(
		new RegExp(`create or replace function ${name}\\([\\s\\S]*?\\$\\$;`, "i"),
	);
	return match?.[0] ?? "";
}

/**
 * The pre-F4a bodies, to prove the replacements carry the old function forward
 * line-by-line (an ordered-subsequence check: every pre-existing line must
 * still appear, in order, in the new body).
 */
const preGuardBody = functionBody(
	"app\\.assert_account_can_write",
	readMigration("20261201000000_trial_invoice_cap.sql")
		.split("\n")
		.filter((line) => !line.trimStart().startsWith("--"))
		.join("\n"),
);
const preSeedBody =
	functionBody(
		"public\\.seed_workspace_pipeline_stages",
		readMigration("20261204000005_pipeline.sql"),
	) || "";

function lineSequence(source: string) {
	return source
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
}

function carriesForward(before: string, after: string) {
	const wanted = lineSequence(before);
	const candidates = lineSequence(after);
	let matched = 0;
	for (const line of candidates) {
		if (matched < wanted.length && line === wanted[matched]) matched++;
	}
	return matched;
}

describe("audit hardening follow-up — DB H-1 / Security M-2 opportunities tenancy trigger", () => {
	it("defines a SECURITY DEFINER guard with a pinned search_path, revoked from the end-user roles", () => {
		const guard = functionBody("public\\.opportunities_tenancy_guard");
		expect(guard).toMatch(/security definer/i);
		expect(guard).toMatch(/set search_path = public, pg_temp/i);
		expect(upBody).toMatch(
			/revoke all on function public\.opportunities_tenancy_guard\(\)\s+from public, anon, authenticated/i,
		);
	});

	it("pins client_id, stage_id, owner_id (or null) and converted_invoice_id (or null) to the workspace", () => {
		const guard = functionBody("public\\.opportunities_tenancy_guard");
		expect(guard).toMatch(
			/from public\.clients c\s+where c\.id = new\.client_id\s+and c\.workspace_id = new\.workspace_id/i,
		);
		expect(guard).toMatch(
			/from public\.pipeline_stages s\s+where s\.id = new\.stage_id\s+and s\.workspace_id = new\.workspace_id/i,
		);
		expect(guard).toMatch(
			/from public\.workspace_members o\s+where o\.workspace_id = new\.workspace_id\s+and o\.user_id = new\.owner_id/i,
		);
		expect(guard).toMatch(
			/from public\.invoices i\s+where i\.id = new\.converted_invoice_id\s+and i\.workspace_id = new\.workspace_id/i,
		);
		// owner_id and converted_invoice_id stay nullable.
		expect(guard).toMatch(/if new\.owner_id is not null/i);
		expect(guard).toMatch(/if new\.converted_invoice_id is not null/i);
	});

	it("attaches a BEFORE INSERT OR UPDATE trigger on opportunities (fires for every role)", () => {
		expect(upBody).toMatch(
			/create trigger opportunities_tenancy_guard\s+before insert or update on public\.opportunities\s+for each row execute function public\.opportunities_tenancy_guard\(\)/i,
		);
		expect(upBody).toMatch(
			/drop trigger if exists opportunities_tenancy_guard on public\.opportunities/i,
		);
	});
});

describe("audit hardening follow-up — DB M-1 workspace seed exemption", () => {
	it("sets the transaction-local flag in the seed before the insert", () => {
		const seed = functionBody("public\\.seed_workspace_pipeline_stages");
		const setConfig = seed.indexOf(
			"perform set_config('invoicly.workspace_seed', '1', true)",
		);
		const insert = seed.indexOf("insert into public.pipeline_stages");
		expect(setConfig).toBeGreaterThan(-1);
		expect(insert).toBeGreaterThan(-1);
		expect(setConfig).toBeLessThan(insert);
	});

	it("returns early from the account guard when the flag is set", () => {
		const guard = functionBody("app\\.assert_account_can_write");
		expect(guard).toMatch(
			/if current_setting\('invoicly\.workspace_seed', true\) = '1' then\s+return coalesce\(new, old\);\s+end if;/i,
		);
	});

	it("carries the pre-F4a guard body forward, adding only the exemption", () => {
		const guard = functionBody("app\\.assert_account_can_write");
		expect(preGuardBody.length).toBeGreaterThan(0);
		expect(carriesForward(preGuardBody, guard)).toBe(
			lineSequence(preGuardBody).length,
		);
		// The exemption is the only structural addition: still one early role gate,
		// the trial/read-only raises, and the fail-open branch.
		expect(guard).toMatch(/TRIAL_INVOICE_LIMIT_REACHED/);
		expect(guard).toMatch(/ACCOUNT_READ_ONLY/);
		expect(guard).toMatch(/app\.owner_is_writable\(v_owner\)/);
	});

	it("carries the pre-F4a seed body forward, adding only the set_config", () => {
		const seed = functionBody("public\\.seed_workspace_pipeline_stages");
		expect(preSeedBody.length).toBeGreaterThan(0);
		expect(carriesForward(preSeedBody, seed)).toBe(
			lineSequence(preSeedBody).length,
		);
	});

	it("re-revokes the replaced functions from the end-user roles", () => {
		expect(upBody).toMatch(
			/revoke all on function public\.seed_workspace_pipeline_stages\(\)\s+from public, anon, authenticated/i,
		);
		expect(upBody).toMatch(
			/revoke all on function app\.assert_account_can_write\(\)\s+from public, anon, authenticated/i,
		);
	});
});

describe("audit hardening follow-up — DB M-2 FK indexes", () => {
	it("adds the opportunities(client_id) and opportunities(stage_id) FK indexes", () => {
		expect(upBody).toMatch(
			/create index if not exists opportunities_client_id_idx\s+on public\.opportunities \(client_id\)/i,
		);
		expect(upBody).toMatch(
			/create index if not exists opportunities_stage_id_idx\s+on public\.opportunities \(stage_id\)/i,
		);
	});
});

describe("audit hardening follow-up — Security L1 truncate guard revoke", () => {
	it("revokes the truncate guard function from PUBLIC and the end-user roles", () => {
		expect(upBody).toMatch(
			/revoke all on function public\.invoice_versions_block_truncate\(\)\s+from public, anon, authenticated/i,
		);
	});
});

describe("audit hardening follow-up — reversible", () => {
	it("documents a down section that restores every touched object", () => {
		expect(downIndex).toBeGreaterThan(-1);
		for (const needle of [
			/drop trigger if exists opportunities_tenancy_guard on public\.opportunities/i,
			/drop function if exists public\.opportunities_tenancy_guard\(\)/i,
			/drop index if exists public\.opportunities_client_id_idx/i,
			/drop index if exists public\.opportunities_stage_id_idx/i,
			/grant execute on function public\.invoice_versions_block_truncate\(\) to public/i,
			/re-create app\.assert_account_can_write\(\) exactly as defined in/i,
			/re-create public\.seed_workspace_pipeline_stages\(\) exactly as defined in/i,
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

/**
 * The two doc/comment fixes the re-audit named (auditor doc items). Asserting
 * them here keeps the correction from silently regressing, since neither has a
 * runtime effect.
 */
describe("audit hardening — doc fixes", () => {
	const w7 = readMigration("20261206000001_audit_hardening.sql");

	it("corrects the inaccurate invoice_audit_log precedent comment", () => {
		expect(w7).not.toMatch(/exactly like invoice_audit_log/i);
		expect(w7).toMatch(/is NOT a precedent for this revoke/i);
		expect(w7).toMatch(/never\n--\s*stripped service_role/i);
	});

	it("documents the full mint_invoice_token down reversal", () => {
		expect(w7).toMatch(/restore BOTH up differences/i);
		expect(w7).toMatch(/token_revoked_at` is set \(unconditionally\)/i);
	});
});
