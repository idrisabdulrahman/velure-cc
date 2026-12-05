import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * M3 — versioned corrections and the grace delete, at the data layer.
 *
 * The audit transport is mocked (no route in Node) so each guard's entry can be
 * captured. The C2/C3 SQL guards are pinned by the migration contract test; the
 * fake models the RPC's transactional shape so the data-layer seam is exercised
 * without a database.
 */

vi.mock("#/server/data/audit-client", () => ({
	recordInvoiceAudit: vi.fn(async () => {}),
}));

import { recordInvoiceAudit } from "./audit-client";
import { correctInvoice, listInvoiceVersions, remove } from "./invoices";
import { createFakeSupabase, type FakeTables } from "./testing/fake-db";

const USER = "user-a";
const VIEWER = "user-v";
const WS = "ws-a";
const ISSUED = "inv-issued";
const DRAFT = "inv-draft";

function workspaceRow() {
	return {
		id: WS,
		owner_id: USER,
		name: "Alpha",
		legal_name: "Alpha Legal",
		email: "alpha@example.test",
		phone: "",
		address: "1 Test Way",
		base_currency: "NGN",
		country_code: "NG",
		default_payment_terms_days: 14,
		tax_id: "8129473650",
		rc_number: "RC-1234567",
		seller_tax_status: "vat_registered",
		tax_rule_set_version: "ng-2026-q1",
		invoice_template_defaults: null,
		reminder_signature: "Team",
		reminders_enabled: true,
		supplier_profile_status: "complete",
		supplier_profile_issues: [],
		invoice_number_mode: "prefix",
		invoice_number_prefix: "INV",
		next_invoice_sequence: 5,
		updated_at: "2026-01-01T00:00:00.000Z",
	};
}

const ORIGINAL_MONEY = 975.5;

function invoiceRow(id: string, overrides: Record<string, unknown> = {}) {
	return {
		id,
		workspace_id: WS,
		user_id: USER,
		token: `pub-${id}`,
		token_revoked_at: null,
		document_type: "standard",
		invoice_number: id === ISSUED ? "INV-2026-000005" : "INV-2026-000006",
		customer_name: "Customer A",
		customer_id: "client-a",
		currency: "NGN",
		invoice_type: "one-time",
		invoice_size: "A4",
		date_format: "ng",
		payment_terms_days: 14,
		template: "Default",
		issue_date: "2026-01-01",
		due_date: "2027-02-01",
		status: "draft",
		payment_amount: 0,
		delivered_at: null,
		canceled_at: null,
		paid_at: null,
		payment_reference: null,
		finalized_at: null,
		scheduled_at: null,
		schedule_version: null,
		line_items: [
			{
				id: "li-1",
				name: "Item",
				quantity: 1,
				price: ORIGINAL_MONEY,
				vatCategory: "standard",
			},
		],
		compliance: {
			buyer: { email: "buyer-a@example.test" },
			sellerTaxStatus: "vat_registered",
			taxTreatment: "exclusive_rate",
			taxRate: 5,
			taxRuleSetVersion: "ng-2026-q1",
			subtotal: ORIGINAL_MONEY,
			totalTax: 0,
			grandTotal: ORIGINAL_MONEY,
			netPayable: ORIGINAL_MONEY,
			withholdingTaxAmount: 0,
		},
		fiscalization: null,
		reminder: null,
		sync: null,
		lifecycle: {},
		notes: null,
		internal_notes: null,
		deleted_at: null,
		current_version: 1,
		corrected_at: null,
		created_at: new Date().toISOString(),
		updated_at: "2026-01-02T00:00:00.000Z",
		...overrides,
	};
}

function issuedRow(overrides: Record<string, unknown> = {}) {
	return invoiceRow(ISSUED, {
		status: "unpaid",
		delivered_at: new Date().toISOString(),
		finalized_at: new Date().toISOString(),
		...overrides,
	});
}

function seed(extra: Partial<FakeTables> = {}): FakeTables {
	return {
		workspaces: [workspaceRow()],
		active_workspaces: [
			{ user_id: USER, workspace_id: WS },
			{ user_id: VIEWER, workspace_id: WS },
		],
		workspace_members: [
			{ workspace_id: WS, user_id: USER, role: "owner" },
			{ workspace_id: WS, user_id: VIEWER, role: "viewer" },
		],
		clients: [{ id: "client-a", workspace_id: WS, name: "Customer A" }],
		invoices: [issuedRow() as never, invoiceRow(DRAFT) as never],
		payment_transactions: [],
		payment_charges: [],
		invoice_delivery_events: [],
		invoice_versions: [],
		...extra,
	};
}

function row(tables: FakeTables, id: string) {
	return (tables.invoices as Record<string, unknown>[]).find(
		(entry) => entry.id === id,
	);
}

function auditActions() {
	return vi
		.mocked(recordInvoiceAudit)
		.mock.calls.map((call) => (call[2] as { action: string }).action);
}

beforeEach(() => {
	vi.mocked(recordInvoiceAudit).mockClear();
});

describe("correctInvoice", () => {
	it("creates version 2 and keeps version 1's money exactly", async () => {
		const { client, tables } = createFakeSupabase(seed());

		const result = await correctInvoice(client, USER, {
			id: ISSUED,
			reason: "Corrected payment instructions",
			notes: "Revised note",
		});
		expect(result.version).toBe(2);
		expect(row(tables, ISSUED)?.current_version).toBe(2);
		expect(row(tables, ISSUED)?.notes).toBe("Revised note");

		const versions = await listInvoiceVersions(client, USER, ISSUED);
		expect(versions.map((entry) => entry.version)).toEqual([2, 1]);
		expect(versions[1]?.invoice.lineItems[0]?.price).toBe(ORIGINAL_MONEY);
		expect(versions[1]?.invoice.compliance?.grandTotal).toBe(ORIGINAL_MONEY);
		expect(versions[1]?.reason).toBe("Corrected payment instructions");
		expect(auditActions()).toContain("invoice.correct");
	});

	it("never lets a correction write the server-owned fiscalization snapshot", async () => {
		const base = invoiceRow(ISSUED).compliance as Record<string, unknown>;
		const forged = {
			status: "mock_cleared",
			provider: "mock",
			environment: "sandbox",
			mock: true,
			mockIrn: "MOCK-IRN-client-forged",
			qrCodePayload: "MOCK-SANDBOX|NOT-NRS-CLEARED|client-forged",
		};
		const { client, tables } = createFakeSupabase(
			seed({
				invoices: [
					issuedRow({
						compliance: { ...base, fiscalization: forged },
					}) as never,
				],
			}),
		);
		await correctInvoice(client, USER, {
			id: ISSUED,
			reason: "Correct note",
			notes: "revised",
		});
		expect(
			row(tables, ISSUED)?.compliance as Record<string, unknown>,
		).not.toHaveProperty("fiscalization");
	});

	it("refuses a draft and logs the blocked attempt", async () => {
		const { client, tables } = createFakeSupabase(seed());
		await expect(
			correctInvoice(client, USER, {
				id: DRAFT,
				reason: "Should not apply",
				notes: "nope",
			}),
		).rejects.toThrow(/INVOICE_NOT_ISSUED/);
		expect(row(tables, DRAFT)?.current_version).toBe(1);
		expect(auditActions()).toContain("invoice.edit");
	});

	it("refuses a read-only viewer before the RPC (H1 role mirror)", async () => {
		const { client, tables } = createFakeSupabase(seed());
		await expect(
			correctInvoice(client, VIEWER, {
				id: ISSUED,
				reason: "Blocked",
				notes: "should not apply",
			}),
		).rejects.toThrow(/read-only/);
		// No version was written and the live row is untouched.
		expect(row(tables, ISSUED)?.current_version).toBe(1);
		expect(tables.invoice_versions ?? []).toHaveLength(0);
	});

	it("scopes the version list to the caller's workspace", async () => {
		const { client } = createFakeSupabase(
			seed({
				invoice_versions: [
					{
						id: "version-foreign",
						workspace_id: "ws-other",
						invoice_id: ISSUED,
						version: 7,
						document: invoiceRow(ISSUED),
						reason: "foreign",
						actor_id: "someone",
						actor_type: "user",
						created_at: new Date().toISOString(),
					},
				] as never,
			}),
		);
		const versions = await listInvoiceVersions(client, USER, ISSUED);
		expect(versions).toEqual([]);
	});
});

describe("grace delete through the one guard", () => {
	it("hard deletes a never-delivered issued invoice inside the window", async () => {
		const { client, tables } = createFakeSupabase(seed());
		await remove(client, USER, ISSUED);
		expect(row(tables, ISSUED)).toBeUndefined();
		expect(
			vi
				.mocked(recordInvoiceAudit)
				.mock.calls.some((call) =>
					String((call[2] as { message?: string }).message).includes(
						"grace window",
					),
				),
		).toBe(true);
	});

	it("refuses a read-only viewer before the RPC (H1 role mirror)", async () => {
		const { client, tables } = createFakeSupabase(seed());
		await expect(remove(client, VIEWER, ISSUED)).rejects.toThrow(/read-only/);
		expect(row(tables, ISSUED)).toBeDefined();
	});

	it("refuses a delivered issued invoice (delivery-event evidence)", async () => {
		const { client, tables } = createFakeSupabase(
			seed({
				invoice_delivery_events: [
					{
						id: "delivery-1",
						workspace_id: WS,
						invoice_id: ISSUED,
						status: "sent",
					},
				],
			}),
		);
		await expect(remove(client, USER, ISSUED)).rejects.toThrow(
			/INVOICE_DELETE_DELIVERED/,
		);
		expect(row(tables, ISSUED)).toBeDefined();
	});

	it("refuses an issued invoice whose grace window has passed", async () => {
		const { client, tables } = createFakeSupabase(
			seed({
				invoices: [
					issuedRow({
						delivered_at: null,
						lifecycle: { sentAt: Date.parse("2020-01-01T00:00:00Z") },
						finalized_at: "2020-01-01T00:00:00.000Z",
					}) as never,
				],
			}),
		);
		await expect(remove(client, USER, ISSUED)).rejects.toThrow(
			/INVOICE_DELETE_WINDOW_EXPIRED/,
		);
		expect(row(tables, ISSUED)).toBeDefined();
	});

	it("archives a canceled invoice that once had delivery history", async () => {
		const { client, tables } = createFakeSupabase(
			seed({
				invoices: [
					issuedRow({
						status: "canceled",
						canceled_at: new Date().toISOString(),
					}) as never,
				],
			}),
		);
		await expect(remove(client, USER, ISSUED)).rejects.toThrow(
			/INVOICE_DELETE_HAS_HISTORY/,
		);
		expect(row(tables, ISSUED)?.status).toBe("canceled");
	});

	it("still hard deletes an untouched draft", async () => {
		const { client, tables } = createFakeSupabase(seed());
		await remove(client, USER, DRAFT);
		expect(row(tables, DRAFT)).toBeUndefined();
	});
});
