import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * M4 — per-invoice currency and the captured rate: migration contract.
 *
 * Authored, NOT applied to the linked project (AGENTS.md §13.5). These checks
 * pin the additive schema, the positive-rate guard, the C2/C3 immutable-column
 * recreation and the reversible down section. The SQL is parsed as text, like
 * the other migration contract suites; running the real DDL needs
 * `supabase db reset`, which is out of scope for a lane.
 */

const sql = readFileSync(
	fileURLToPath(
		new URL(
			"../../../supabase/migrations/20261204000003_invoice_currency_rate.sql",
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

describe("invoice currency-rate migration", () => {
	it("adds the three captured-rate columns without rewriting any invoice", () => {
		expect(upBody).toMatch(
			/add column if not exists exchange_rate numeric\(20, 6\) null/i,
		);
		expect(upBody).toMatch(
			/add column if not exists exchange_rate_source text null/i,
		);
		expect(upBody).toMatch(
			/add column if not exists exchange_rate_captured_at timestamptz null/i,
		);
		// No data write of its own: it only adds schema and a trigger function.
		expect(
			upBody.slice(0, upBody.indexOf("create or replace function")),
		).not.toMatch(/update public\.invoices|insert into public\.invoices/i);
	});

	it("keeps a captured rate strictly positive", () => {
		expect(upBody).toMatch(
			/add constraint invoices_exchange_rate_positive\s+check \(exchange_rate is null or exchange_rate > 0\)/i,
		);
	});

	it("makes the captured rate immutable on an issued invoice", () => {
		const match = upBody.match(
			/create or replace function public\.invoices_issued_guard_update\([\s\S]*?\$\$;/i,
		);
		const guard = match?.[0] ?? "";
		expect(guard).toMatch(/'exchange_rate'/i);
		expect(guard).toMatch(/'exchange_rate_source'/i);
		expect(guard).toMatch(/'exchange_rate_captured_at'/i);
		// The M3 guard body is carried forward unchanged.
		expect(guard).toMatch(
			/current_setting\('invoicly\.invoice_correction', true\) = '1'/i,
		);
		expect(guard).toMatch(/payment_amount cannot decrease/i);
		expect(guard).toMatch(/'current_version'/i);
		expect(guard).toMatch(/'corrected_at'/i);
	});

	it("is reversible: the down section is documented, executable-free SQL", () => {
		expect(downIndex).toBeGreaterThan(-1);
		expect(downSql).toMatch(
			/drop constraint if exists invoices_exchange_rate_positive/i,
		);
		expect(downSql).toMatch(/drop column if exists exchange_rate_captured_at/i);
		expect(downSql).toMatch(/drop column if exists exchange_rate_source/i);
		expect(downSql).toMatch(/drop column if exists exchange_rate/i);
		const executableDown = downSql
			.split("\n")
			.filter((line) => line.trim().length > 0)
			.filter((line) => !line.trim().startsWith("--"));
		expect(executableDown).toEqual([]);
	});
});
