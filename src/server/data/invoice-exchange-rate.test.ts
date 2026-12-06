import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * M4 — rate capture at issue and the NGN reconciliation lens, exercised through
 * the real `createDraft` write path against the in-memory Supabase double.
 *
 * The provider is stubbed (never dialled) and the audit transport is a no-op.
 * The point of these probes is that a foreign-currency issuance either stores
 * the captured rate or is refused — there is no third, silently-wrong outcome.
 */

vi.mock("#/server/data/audit-client", () => ({
	recordInvoiceAudit: vi.fn(async () => {}),
}));

import {
	EXCHANGE_RATE_SOURCE,
	EXCHANGE_RATE_UNAVAILABLE,
} from "#/server/exchange-rate";
import {
	buildInvoiceNgnLens,
	convertProformaToInvoice,
	createDraft,
	updateStatus,
} from "./invoices";
import { NIGERIA_FOREIGN_CURRENCY_WARNING } from "./nigeria";
import { createFakeSupabase, type FakeTables } from "./testing/fake-db";

const USER = "user-a";
const WS = "ws-a";
const CLIENT = "client-a";

function workspaceRow() {
	return {
		id: WS,
		owner_id: USER,
		name: "Alpha",
		legal_name: "Alpha Legal",
		email: "alpha@example.test",
		phone: "",
		address: "1 Test Way",
		address_street: "1 Test Way",
		address_lga: "Lagos Mainland",
		address_state: "Lagos",
		website: "",
		base_currency: "NGN",
		country_code: "NG",
		default_payment_terms_days: 14,
		default_payment_link: null,
		logo_url: null,
		payment_details: null,
		tax_id: "8129473650",
		rc_number: "RC-1234567",
		seller_tax_status: "vat_registered",
		tax_rule_set_version: "ng-2026-q1",
		invoice_template_defaults: {},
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

function seed(): FakeTables {
	return {
		workspaces: [workspaceRow()],
		active_workspaces: [{ user_id: USER, workspace_id: WS }],
		workspace_members: [{ workspace_id: WS, user_id: USER, role: "owner" }],
		clients: [
			{
				id: CLIENT,
				workspace_id: WS,
				owner_id: USER,
				name: "Acme Ltd",
				email: "buyer@example.test",
				contact: { email: "buyer@example.test" },
				currency: "NGN",
				status: "active",
				buyer_type: "b2b",
				buyer_profile_status: "complete",
				buyer_profile_issues: [],
				created_at: "2026-01-01T00:00:00.000Z",
				updated_at: "2026-01-01T00:00:00.000Z",
			},
		],
		invoices: [],
		payment_transactions: [],
		payment_charges: [],
		invoice_delivery_events: [],
	};
}

function draftInput(currency: string) {
	return {
		token: "",
		invoiceNumber: "INV-2026-0007",
		customerId: CLIENT,
		customerName: "Acme Ltd",
		currency,
		issueDate: "2026-01-01",
		dueDate: "2099-02-01",
		deliveryType: "create" as const,
		lineItems: [
			{
				id: "li-1",
				name: "Service",
				quantity: 1,
				price: 5000,
				unit: "hour",
				vatCategory: "standard" as const,
				classificationCode: "SVC-001",
			},
		],
		// A foreign invoice to any buyer currently requires the CBN notice
		// (assertInvoiceInput); the notice is not a rate and never substitutes
		// for the captured one.
		compliance: {
			buyer: { email: "buyer@example.test", countryCode: "US" as const },
			regulatoryNotice: NIGERIA_FOREIGN_CURRENCY_WARNING,
		},
	};
}

function providerResponse(ngnPerUnit: number) {
	return {
		ok: true,
		status: 200,
		json: async () => ({ date: "2026-12-04", usd: { ngn: ngnPerUnit } }),
	} as Response;
}

beforeEach(() => {
	vi.clearAllMocks();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("M4 rate capture at issue", () => {
	it("captures and stores the live rate on a foreign-currency issue", async () => {
		const { client, tables } = createFakeSupabase(seed());
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => providerResponse(1500.25)),
		);

		const created = await createDraft(client, USER, draftInput("USD"));

		const row = (tables.invoices as Array<Record<string, unknown>>)[0];
		expect(row.exchange_rate).toBe(1500.25);
		expect(row.exchange_rate_source).toBe(EXCHANGE_RATE_SOURCE);
		expect(row.exchange_rate_captured_at).toBeTruthy();
		// The mapped invoice carries the same captured authority.
		expect(created.exchangeRate).toBe(1500.25);
	});

	it("refuses issuance when the live rate cannot be captured, storing nothing", async () => {
		const { client, tables } = createFakeSupabase(seed());
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("provider offline");
			}),
		);

		await expect(
			createDraft(client, USER, draftInput("GBP")),
		).rejects.toMatchObject({
			code: EXCHANGE_RATE_UNAVAILABLE,
		});
		expect((tables.invoices as unknown[]).length).toBe(0);
	});

	it("never calls the provider for an NGN invoice", async () => {
		const { client } = createFakeSupabase(seed());
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		const created = await createDraft(client, USER, draftInput("NGN"));

		expect(fetchMock).not.toHaveBeenCalled();
		expect(created.exchangeRate).toBeUndefined();
	});

	it("never re-prices an already-issued legacy foreign invoice", async () => {
		const { client, tables } = createFakeSupabase(seed());
		(tables.invoices as Array<Record<string, unknown>>).push({
			id: "inv-legacy-usd",
			workspace_id: WS,
			user_id: USER,
			token: "pub-legacy-usd",
			document_type: "standard",
			invoice_number: "INV-2026-9999",
			customer_name: "Old Co",
			customer_id: CLIENT,
			currency: "USD",
			invoice_type: "one-time",
			invoice_size: "A4",
			date_format: "ng",
			payment_terms_days: 14,
			template: "Default",
			issue_date: "2026-01-01",
			due_date: "2099-02-01",
			status: "unpaid",
			payment_amount: 0,
			delivered_at: "2026-01-05T00:00:00.000Z",
			finalized_at: "2026-01-05T00:00:00.000Z",
			canceled_at: null,
			deleted_at: null,
			line_items: [
				{
					id: "li-1",
					name: "Old",
					quantity: 1,
					price: 100,
					vatCategory: "standard",
				},
			],
			compliance: { buyer: { email: "old@example.test" }, netPayable: 100 },
			fiscalization: null,
			reminder: null,
			sync: null,
			lifecycle: { sentAt: 1 },
			notes: null,
			internal_notes: null,
			exchange_rate: null,
			exchange_rate_source: null,
			exchange_rate_captured_at: null,
			created_at: "2026-01-01T00:00:00.000Z",
			updated_at: "2026-01-05T00:00:00.000Z",
		});
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		await updateStatus(client, USER, { id: "inv-legacy-usd", status: "paid" });

		// An already-issued document is never recomputed from today's rate; the
		// missing rate stays missing and the NGN lens reports it as unavailable.
		expect(fetchMock).not.toHaveBeenCalled();
		const row = (tables.invoices as Array<Record<string, unknown>>).find(
			(entry) => entry.id === "inv-legacy-usd",
		);
		expect(row?.exchange_rate).toBeNull();
		expect(row?.status).toBe("paid");
	});
});

describe("M4 rate capture on pro-forma conversion (H-1)", () => {
	it("captures and stores the live rate when a carried deposit issues the conversion", async () => {
		const { client, tables } = createFakeSupabase(seed());
		tables.account_entitlements = [];
		(tables.invoices as Array<Record<string, unknown>>).push({
			id: "inv-usd-proforma",
			workspace_id: WS,
			user_id: USER,
			token: "pub-usd-proforma",
			token_revoked_at: null,
			document_type: "proforma",
			invoice_number: "PF-2026-0001",
			customer_id: CLIENT,
			customer_name: "Acme Ltd",
			currency: "USD",
			invoice_type: "one-time",
			invoice_size: "A4",
			date_format: "ng",
			payment_terms_days: 14,
			template: "Default",
			issue_date: "2026-01-01",
			due_date: "2099-02-01",
			status: "unpaid",
			// A deposit carried into the new invoice makes it land issued.
			payment_amount: 500,
			delivered_at: "2026-01-05T00:00:00.000Z",
			finalized_at: "2026-01-05T00:00:00.000Z",
			canceled_at: null,
			deleted_at: null,
			line_items: [
				{
					id: "li-1",
					name: "Service",
					quantity: 1,
					price: 500,
					unit: "unit",
					vatCategory: "standard",
					classificationCode: "SVC-001",
				},
			],
			compliance: { buyer: { email: "buyer@example.test" }, netPayable: 500 },
			fiscalization: null,
			reminder: null,
			sync: null,
			lifecycle: { paymentReceivedAt: 1 },
			notes: null,
			internal_notes: null,
			created_at: "2026-01-01T00:00:00.000Z",
			updated_at: "2026-01-05T00:00:00.000Z",
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => providerResponse(1500.25)),
		);

		const { id } = await convertProformaToInvoice(
			client,
			USER,
			"inv-usd-proforma",
		);

		const row = (tables.invoices as Array<Record<string, unknown>>).find(
			(entry) => entry.id === id,
		);
		expect(row?.status).toBe("paid");
		expect(row?.exchange_rate).toBe(1500.25);
		expect(row?.exchange_rate_source).toBe(EXCHANGE_RATE_SOURCE);
	});

	it("refuses the conversion (storing nothing) when the rate cannot be captured", async () => {
		const { client, tables } = createFakeSupabase(seed());
		tables.account_entitlements = [];
		(tables.invoices as Array<Record<string, unknown>>).push({
			id: "inv-gbp-proforma",
			workspace_id: WS,
			user_id: USER,
			token: "pub-gbp-proforma",
			token_revoked_at: null,
			document_type: "proforma",
			invoice_number: "PF-2026-0002",
			customer_id: CLIENT,
			customer_name: "Acme Ltd",
			currency: "GBP",
			invoice_type: "one-time",
			invoice_size: "A4",
			date_format: "ng",
			payment_terms_days: 14,
			template: "Default",
			issue_date: "2026-01-01",
			due_date: "2099-02-01",
			status: "unpaid",
			payment_amount: 500,
			delivered_at: "2026-01-05T00:00:00.000Z",
			finalized_at: "2026-01-05T00:00:00.000Z",
			canceled_at: null,
			deleted_at: null,
			line_items: [
				{
					id: "li-1",
					name: "Service",
					quantity: 1,
					price: 500,
					unit: "unit",
					vatCategory: "standard",
					classificationCode: "SVC-001",
				},
			],
			compliance: { buyer: { email: "buyer@example.test" }, netPayable: 500 },
			fiscalization: null,
			reminder: null,
			sync: null,
			lifecycle: { paymentReceivedAt: 1 },
			notes: null,
			internal_notes: null,
			created_at: "2026-01-01T00:00:00.000Z",
			updated_at: "2026-01-05T00:00:00.000Z",
		});
		const before = (tables.invoices as unknown[]).length;
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("provider offline");
			}),
		);

		await expect(
			convertProformaToInvoice(client, USER, "inv-gbp-proforma"),
		).rejects.toMatchObject({ code: EXCHANGE_RATE_UNAVAILABLE });
		// No new invoice row was written.
		expect((tables.invoices as unknown[]).length).toBe(before);
	});
});

describe("M4 NGN reconciliation lens", () => {
	it("sums through each invoice's captured rate and flags a missing one", () => {
		const row = (
			overrides: Partial<{
				status: string;
				currency: string;
				total: number;
				balance: number;
				exchangeRate: number;
			}>,
		) => ({
			documentType: "standard",
			status: "unpaid",
			currency: "NGN",
			total: 0,
			balance: 0,
			paymentAmount: 0,
			...overrides,
		});

		const lens = buildInvoiceNgnLens([
			row({ currency: "NGN", total: 100, balance: 100 }),
			row({ currency: "USD", total: 100, balance: 100, exchangeRate: 1500 }),
			row({ currency: "GBP", total: 100, balance: 100 }),
		]);

		// ₦100.00 (10,000 kobo) + $100.00 × 1500 (15,000,000 kobo).
		expect(lens.openMinor).toBe(15_010_000);
		expect(lens.totalMinor).toBe(15_010_000);
		expect(lens.countedCount).toBe(2);
		expect(lens.missingRateCount).toBe(1);
	});
});
