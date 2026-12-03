import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Trial lifecycle email migration contract (authored, not applied).
 *
 * The database stays the enforcement boundary; this migration only adds the two
 * owner-facing notices and the two bounded, service-role-only RPCs the mailer
 * reads. These checks lock the invariants a reviewer cares about — recipient is
 * the account owner, slices are narrow and clamped, and the file is reversible
 * — without connecting to a database.
 */

const sql = readFileSync(
	fileURLToPath(
		new URL(
			"../../../supabase/migrations/20261201000001_trial_lifecycle_emails.sql",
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

const warningsRpc =
	upBody.match(
		/create or replace function public\.list_due_trial_warnings\([\s\S]*?\$\$;/i,
	)?.[0] ?? "";
const lapsedRpc =
	upBody.match(
		/create or replace function public\.list_due_trial_lapsed\([\s\S]*?\$\$;/i,
	)?.[0] ?? "";

describe("trial lifecycle email migration", () => {
	it("adds the two idempotency columns on the entitlement row", () => {
		expect(upBody).toMatch(
			/alter table public\.account_entitlements\s+add column trial_reminder_sent_for timestamptz,\s+add column trial_lapsed_notice_sent_at timestamptz/i,
		);
		// The warning stores the trial_ends_at VALUE, not the send time, so a
		// later clock would warn again.
		expect(upSql).toMatch(/Store\s+the VALUE/i);
	});

	it("adds one partial index over the live-trial clock only", () => {
		expect(upBody).toMatch(
			/create index account_entitlements_trial_lifecycle_idx\s+on public\.account_entitlements \(trial_ends_at\)\s+where status = 'trial'/i,
		);
	});

	it("addresses the owner, never a customer", () => {
		for (const block of [warningsRpc, lapsedRpc]) {
			expect(block).toMatch(
				/join better_auth\."user" u on u\.id = e\.owner_id/i,
			);
			// The owner's email is the only recipient source.
			expect(block).toMatch(/\bu\.email\b/);
			expect(block).not.toMatch(/customer/i);
		}
	});

	it("binds both RPCs to the service role with a fixed search_path", () => {
		for (const block of [warningsRpc, lapsedRpc]) {
			expect(block).toMatch(/security definer/i);
			expect(block).toMatch(/set search_path = public, pg_temp/i);
		}
		expect(upBody).toMatch(
			/revoke all on function public\.list_due_trial_warnings\(integer, integer\) from public, anon, authenticated/i,
		);
		expect(upBody).toMatch(
			/grant execute on function public\.list_due_trial_warnings\(integer, integer\) to service_role/i,
		);
		expect(upBody).toMatch(
			/revoke all on function public\.list_due_trial_lapsed\(integer\) from public, anon, authenticated/i,
		);
		expect(upBody).toMatch(
			/grant execute on function public\.list_due_trial_lapsed\(integer\) to service_role/i,
		);
	});

	it("returns only live trials inside the window and not yet warned", () => {
		expect(warningsRpc).toMatch(/e\.status = 'trial'/i);
		expect(warningsRpc).toMatch(/e\.trial_ends_at > now\(\)/i);
		expect(warningsRpc).toMatch(
			/e\.trial_ends_at <= now\(\) \+ make_interval/i,
		);
		expect(warningsRpc).toMatch(
			/days => least\(greatest\(coalesce\(p_days, 3\), 1\), 30\)/i,
		);
		expect(warningsRpc).toMatch(
			/trial_reminder_sent_for is null\s+or e\.trial_reminder_sent_for < e\.trial_ends_at/i,
		);
		expect(warningsRpc).toMatch(
			/limit least\(greatest\(coalesce\(p_limit, 5\), 1\), 50\)/i,
		);
	});

	it("returns only lapsed trials whose notice is unsent, and never paid rows", () => {
		expect(lapsedRpc).toMatch(/e\.status = 'trial'/i);
		expect(lapsedRpc).toMatch(/e\.trial_ends_at <= now\(\)/i);
		expect(lapsedRpc).toMatch(/trial_lapsed_notice_sent_at is null/i);
		// The lapse RPC does not filter on the warning marker: an owner who was
		// warned still gets the lapse notice.
		expect(lapsedRpc).not.toMatch(/trial_reminder_sent_for/i);
		expect(lapsedRpc).toMatch(
			/limit least\(greatest\(coalesce\(p_limit, 5\), 1\), 50\)/i,
		);
	});

	it("is reversible: the down section drops every object it creates", () => {
		expect(downIndex).toBeGreaterThan(-1);
		expect(downSql).toMatch(
			/drop function if exists public\.list_due_trial_lapsed\(integer\)/i,
		);
		expect(downSql).toMatch(
			/drop function if exists public\.list_due_trial_warnings\(integer, integer\)/i,
		);
		expect(downSql).toMatch(
			/drop index if exists public\.account_entitlements_trial_lifecycle_idx/i,
		);
		expect(downSql).toMatch(
			/drop column if exists trial_lapsed_notice_sent_at/i,
		);
		expect(downSql).toMatch(/drop column if exists trial_reminder_sent_for/i);

		const executableDown = downSql
			.split("\n")
			.filter((line) => line.trim().length > 0)
			.filter((line) => !line.trim().startsWith("--"));
		expect(executableDown).toEqual([]);
	});
});
