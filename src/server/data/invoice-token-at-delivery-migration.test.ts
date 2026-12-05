import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * M2-2 + H1 — token minted at delivery, role-checked: migration contract.
 *
 * Authored, NOT applied to the linked project (AGENTS.md §13.5). These checks
 * pin the role gate the independent audit found missing: `mint_invoice_token`
 * is granted to `authenticated`, so membership alone (which admits a read-only
 * viewer) is not enough. It must require role `owner|member` via the shared
 * `app.can_write_workspace` helper before it touches the row, and it must still
 * refuse a non-delivering owner. The SQL is parsed as text like the other
 * migration contract suites.
 */

const sql = readFileSync(
	fileURLToPath(
		new URL(
			"../../../supabase/migrations/20261204000002_invoice_token_at_delivery.sql",
			import.meta.url,
		),
	),
	"utf8",
);

const downIndex = sql.indexOf("-- down (reversible)");
const upSql = downIndex === -1 ? sql : sql.slice(0, downIndex);
const downSql = downIndex === -1 ? "" : sql.slice(downIndex);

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

describe("invoice token at delivery migration", () => {
	it("mints only for a delivery-capable owner", () => {
		const hasDelivery = functionBody("app\\.owner_has_delivery");
		expect(hasDelivery).toMatch(/security definer/i);
		expect(hasDelivery).toMatch(/e\.status = 'internal'/i);
		expect(hasDelivery).toMatch(/e\.plan in \('starter', 'pro'\)/i);
		expect(upBody).toMatch(
			/revoke all on function app\.owner_has_delivery\(text\)\s+from public, anon, authenticated/i,
		);

		const mint = functionBody("public\\.mint_invoice_token");
		expect(mint).toMatch(/security definer/i);
		expect(mint).toMatch(/app\.owner_has_delivery\(v_owner\)/i);
		expect(mint).toMatch(/CAPABILITY_REQUIRED/i);
		expect(mint).toMatch(/errcode = 'PT403'/i);
	});

	it("refuses a viewer: membership alone is not enough (H1)", () => {
		const mint = functionBody("public\\.mint_invoice_token");
		// Membership still answers "not found" for a non-member (no oracle).
		expect(mint).toMatch(
			/app\.is_workspace_member\(v_invoice\.workspace_id\)/i,
		);
		// A viewer is a member; the shared role helper is the extra gate.
		expect(mint).toMatch(
			/app\.can_write_workspace\(v_invoice\.workspace_id\)/i,
		);
		expect(mint).toMatch(/ROLE_FORBIDDEN/i);
		// The role gate runs BEFORE the delivery capability is consulted, so a
		// viewer is refused even on a delivering account.
		const roleIndex = mint.indexOf("can_write_workspace");
		const deliveryIndex = mint.indexOf("owner_has_delivery");
		expect(roleIndex).toBeGreaterThan(-1);
		expect(deliveryIndex).toBeGreaterThan(roleIndex);
	});

	it("is granted only to authenticated/service_role and is reversible", () => {
		expect(upBody).toMatch(
			/grant execute on function public\.mint_invoice_token\(uuid\)\s+to authenticated, service_role/i,
		);
		expect(downIndex).toBeGreaterThan(-1);
		expect(downSql).toMatch(
			/drop function if exists public\.mint_invoice_token\(uuid\)/i,
		);
		expect(downSql).toMatch(
			/drop function if exists app\.owner_has_delivery\(text\)/i,
		);
	});
});
