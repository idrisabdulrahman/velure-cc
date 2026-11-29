import { describe, expect, it, vi } from "vitest";

/**
 * INV-15 — a status filter must filter the invoice list, not only the summary.
 *
 * `listPage` used to skip post-filtering when the only filter was a status,
 * because `fetchWorkspaceInvoiceRows` was assumed to push it to SQL. It never
 * did, so selecting "Draft" changed the summary counts while the table kept
 * showing every status. This pins the list and the summary to the same rows.
 */

vi.mock("#/server/data/audit-client", () => ({
	recordInvoiceAudit: vi.fn(async () => {}),
}));

import { list, listPage, listSummary } from "./invoices";
import { createFakeSupabase, type FakeTables } from "./testing/fake-db";

const USER = "user-a";
const WS = "ws-a";

function invoiceRow(
	id: string,
	number: string,
	status: "draft" | "canceled",
): Record<string, unknown> {
	return {
		id,
		workspace_id: WS,
		user_id: USER,
		token: `pub-${id}`,
		token_revoked_at: null,
		document_type: "standard",
		invoice_number: number,
		customer_name: "Customer A",
		customer_id: null,
		currency: "NGN",
		invoice_type: "one-time",
		invoice_size: "A4",
		date_format: "ng",
		payment_terms_days: 14,
		template: "Default",
		issue_date: "2026-01-01",
		due_date: "2026-02-01",
		status,
		payment_amount: 0,
		delivered_at: null,
		canceled_at: status === "canceled" ? "2026-01-10T00:00:00.000Z" : null,
		paid_at: null,
		payment_reference: null,
		finalized_at: null,
		scheduled_at: null,
		schedule_version: null,
		line_items: [{ id: "li-1", name: "Item", quantity: 1, price: 100 }],
		compliance: { subtotal: 100, netPayable: 100, grandTotal: 100 },
		fiscalization: null,
		reminder: { enabled: true, paused: false, stage: "none" },
		sync: null,
		lifecycle: {},
		notes: null,
		internal_notes: null,
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-06T00:00:00.000Z",
	};
}

function seed(): FakeTables {
	return {
		workspaces: [
			{
				id: WS,
				owner_id: USER,
				name: "Alpha",
				legal_name: "Alpha Legal",
				base_currency: "NGN",
				seller_tax_status: "vat_registered",
				next_invoice_sequence: 4,
				updated_at: "2026-01-01T00:00:00.000Z",
			},
		],
		active_workspaces: [{ user_id: USER, workspace_id: WS }],
		workspace_members: [{ workspace_id: WS, user_id: USER, role: "owner" }],
		clients: [],
		invoices: [
			invoiceRow("inv-1", "INV-2026-0001", "draft"),
			invoiceRow("inv-2", "INV-2026-0002", "draft"),
			invoiceRow("inv-3", "INV-2026-0003", "canceled"),
		],
	};
}

describe("invoice list status filter", () => {
	it("returns only rows of the requested derived status", async () => {
		const { client } = createFakeSupabase(seed());

		const drafts = await listPage(client, USER, {
			status: "draft",
			pageSize: 25,
		});
		expect(drafts.page.map((invoice) => invoice.invoiceNumber).sort()).toEqual([
			"INV-2026-0001",
			"INV-2026-0002",
		]);

		const canceled = await listPage(client, USER, {
			status: "canceled",
			pageSize: 25,
		});
		expect(canceled.page.map((invoice) => invoice.invoiceNumber)).toEqual([
			"INV-2026-0003",
		]);
	});

	it("makes the list and the summary agree on the filtered count", async () => {
		const { client } = createFakeSupabase(seed());

		const page = await listPage(client, USER, {
			status: "draft",
			pageSize: 25,
		});
		const summary = await listSummary(client, USER, { status: "draft" });
		const summaryCount = summary.currencySummaries.reduce(
			(sum, entry) => sum + entry.totalCount,
			0,
		);

		expect(page.page).toHaveLength(2);
		expect(summaryCount).toBe(2);
	});
});

describe("invoice list pagination past the PostgREST row cap (REL-06)", () => {
	it("reads every live invoice, not only the first 1,000", async () => {
		const total = 1_005;
		const tables: FakeTables = {
			workspaces: [
				{
					id: WS,
					owner_id: USER,
					name: "Alpha",
					legal_name: "Alpha Legal",
					base_currency: "NGN",
					seller_tax_status: "vat_registered",
					next_invoice_sequence: total + 1,
					updated_at: "2026-01-01T00:00:00.000Z",
				},
			],
			active_workspaces: [{ user_id: USER, workspace_id: WS }],
			workspace_members: [{ workspace_id: WS, user_id: USER, role: "owner" }],
			clients: [],
			invoices: Array.from({ length: total }, (_, index) =>
				invoiceRow(
					`inv-${String(index).padStart(4, "0")}`,
					`INV-2026-${String(index).padStart(4, "0")}`,
					"draft",
				),
			),
		};
		const { client } = createFakeSupabase(tables);

		const rows = await list(client, USER);

		// The last row (beyond the 1,000-row PostgREST window) is present.
		expect(rows).toHaveLength(total);
		expect(
			rows.some((invoice) => invoice.invoiceNumber === "INV-2026-1004"),
		).toBe(true);
	});
});
