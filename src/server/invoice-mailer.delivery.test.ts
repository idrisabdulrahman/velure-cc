import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * M2-3 — scheduled email dispatch is delivery.
 *
 * A scheduled invoice carries the public link, so the tick may only send it
 * for an owner whose plan grants `delivery`. A Free/trial owner's invoice stays
 * `scheduled` (queued) and is retried after an upgrade; a Pro owner's invoice
 * sends, mints its public token at first delivery and moves out of scheduled.
 */

const { resendSendSpy, adminClient } = vi.hoisted(() => ({
	resendSendSpy: vi.fn(async () => ({
		data: { id: "email-1" },
		error: null,
	})),
	adminClient: { current: null as unknown },
}));

vi.mock("./supabase", () => ({
	getSupabaseAdminClient: () => adminClient.current,
}));
vi.mock("./env", () => ({
	getServerEnv: (key: string) =>
		key === "RESEND_API_KEY" ? "re_test_key" : "https://invoicly.test",
}));
vi.mock("./pdf", () => ({
	renderInvoicePdf: vi.fn(async () => new Uint8Array([1, 2, 3])),
}));
vi.mock("resend", () => ({
	Resend: class {
		emails = { send: resendSendSpy };
	},
}));

import { createFakeSupabase, type FakeTables } from "./data/testing/fake-db";
import { dispatchScheduledInvoiceEmails } from "./invoice-mailer";

const OWNER = "owner-1";
const WS = "ws-1";
const NOW = new Date("2026-12-04T09:00:00.000Z");

function entitlement(overrides: Record<string, unknown> = {}) {
	return {
		owner_id: OWNER,
		status: "active",
		trial_started_at: null,
		trial_ends_at: null,
		plan: "pro",
		paid_until: "2099-01-01T00:00:00.000Z",
		renewal_reminder_sent_for: null,
		trial_reminder_sent_for: null,
		trial_lapsed_notice_sent_at: null,
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

function scheduledRow(overrides: Record<string, unknown> = {}) {
	return {
		id: "inv-1",
		workspace_id: WS,
		user_id: OWNER,
		token: null,
		token_revoked_at: null,
		document_type: "standard",
		invoice_number: "INV-2026-0001",
		customer_name: "Acme Ltd",
		currency: "NGN",
		invoice_type: "one-time",
		invoice_size: "A4",
		date_format: "ng",
		issue_date: "2026-12-01",
		due_date: "2099-12-31",
		status: "scheduled",
		payment_amount: 0,
		scheduled_at: "2026-12-04T08:00:00.000Z",
		schedule_version: "version-1",
		delivered_at: null,
		canceled_at: null,
		deleted_at: null,
		finalized_at: "2026-12-01T00:00:00.000Z",
		line_items: [{ id: "li-1", name: "Service", quantity: 1, price: 100 }],
		compliance: {
			buyer: { email: "client@example.test" },
			netPayable: 100,
		},
		fiscalization: null,
		reminder: { enabled: true, paused: false, stage: "none" },
		sync: null,
		lifecycle: {},
		notes: null,
		internal_note: null,
		internal_notes: null,
		created_at: "2026-12-01T00:00:00.000Z",
		updated_at: "2026-12-01T00:00:00.000Z",
		...overrides,
	};
}

function tables(
	entitlementRows: Array<Record<string, unknown>>,
	invoice = scheduledRow(),
): FakeTables {
	return {
		workspaces: [{ id: WS, owner_id: OWNER, name: "Alpha" }],
		workspace_members: [{ workspace_id: WS, user_id: OWNER, role: "owner" }],
		account_entitlements: entitlementRows,
		invoices: [invoice],
		invoice_delivery_events: [],
		invoice_audit_log: [],
	};
}

function wire(seed: FakeTables) {
	const fake = createFakeSupabase(seed);
	adminClient.current = fake.client;
	return seed;
}

beforeEach(() => {
	resendSendSpy.mockClear();
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function providerResponse(ngnPerUnit: number) {
	return {
		ok: true,
		status: 200,
		json: async () => ({ date: "2026-12-04", usd: { ngn: ngnPerUnit } }),
	} as Response;
}

describe("dispatchScheduledInvoiceEmails — M2 delivery gate", () => {
	it("queues (never sends) a scheduled invoice for a Free owner", async () => {
		const seed = wire(tables([entitlement({ plan: "free" })]));

		const result = await dispatchScheduledInvoiceEmails(NOW);

		expect(result.sent).toBe(0);
		expect(resendSendSpy).not.toHaveBeenCalled();
		expect(seed.invoices?.[0]?.status).toBe("scheduled");
		expect(seed.invoices?.[0]?.delivered_at).toBeNull();
		// The token is minted at first delivery, which never happened.
		expect(seed.invoices?.[0]?.token).toBeNull();
	});

	it("sends for a Pro owner, mints the token, and moves out of scheduled", async () => {
		const seed = wire(tables([entitlement()]));

		const result = await dispatchScheduledInvoiceEmails(NOW);

		expect(result.sent).toBe(1);
		expect(resendSendSpy).toHaveBeenCalledTimes(1);
		expect(seed.invoices?.[0]?.token).toMatch(/^pub-[0-9a-f-]{36}$/);
		expect(seed.invoices?.[0]?.status).toBe("unpaid");
		expect(seed.invoices?.[0]?.delivered_at).toBe(NOW.toISOString());
		expect(seed.invoice_delivery_events).toHaveLength(1);
	});

	it("keeps an existing token byte-for-byte when it sends", async () => {
		const seed = wire(
			tables([entitlement()], scheduledRow({ token: "existing-token" })),
		);

		const result = await dispatchScheduledInvoiceEmails(NOW);

		expect(result.sent).toBe(1);
		expect(seed.invoices?.[0]?.token).toBe("existing-token");
	});

	it("H-1: captures the live rate before issuing a foreign-currency send", async () => {
		const seed = wire(
			tables([entitlement()], scheduledRow({ currency: "USD" })),
		);
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => providerResponse(1500.25)),
		);

		const result = await dispatchScheduledInvoiceEmails(NOW);

		expect(result.sent).toBe(1);
		expect(seed.invoices?.[0]?.exchange_rate).toBe(1500.25);
		expect(seed.invoices?.[0]?.exchange_rate_source).toBe(
			"fawazahmed0/currency-api",
		);
		expect(seed.invoices?.[0]?.exchange_rate_captured_at).toBeTruthy();
	});

	it("H-1: refuses to send and reschedules when the rate cannot be captured", async () => {
		const seed = wire(
			tables([entitlement()], scheduledRow({ currency: "USD" })),
		);
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("provider offline");
			}),
		);

		const result = await dispatchScheduledInvoiceEmails(NOW);

		// No email is sent, the row stays scheduled, and no rate is stored.
		expect(result.sent).toBe(0);
		expect(resendSendSpy).not.toHaveBeenCalled();
		expect(seed.invoices?.[0]?.status).toBe("scheduled");
		expect(seed.invoices?.[0]?.exchange_rate).toBeUndefined();
	});

	it("M-2: parks non-deliverable rows so a deliverable row behind them still sends", async () => {
		const freeOwner = "owner-free";
		const freeRows = Array.from({ length: 50 }, (_, index) =>
			scheduledRow({
				id: `inv-free-${String(index).padStart(2, "0")}`,
				workspace_id: "ws-free",
				user_id: freeOwner,
				scheduled_at: "2026-12-04T07:00:00.000Z",
			}),
		);
		const proRow = scheduledRow({
			id: "inv-pro",
			scheduled_at: "2026-12-04T08:30:00.000Z",
		});
		const seed: FakeTables = {
			workspaces: [
				{ id: "ws-free", owner_id: freeOwner, name: "Free" },
				{ id: WS, owner_id: OWNER, name: "Pro" },
			],
			workspace_members: [
				{ workspace_id: "ws-free", user_id: freeOwner, role: "owner" },
				{ workspace_id: WS, user_id: OWNER, role: "owner" },
			],
			account_entitlements: [
				entitlement({ owner_id: freeOwner, plan: "free" }),
				entitlement(),
			],
			invoices: [...freeRows, proRow],
			invoice_delivery_events: [],
			invoice_audit_log: [],
		};
		wire(seed);

		// First tick: the 50 Free rows fill the window and are parked forward.
		const first = await dispatchScheduledInvoiceEmails(NOW);
		expect(first.sent).toBe(0);
		expect(resendSendSpy).not.toHaveBeenCalled();
		expect(
			(seed.invoices ?? [])
				.filter((row) => String(row.id).startsWith("inv-free-"))
				.every((row) => Date.parse(String(row.scheduled_at)) > NOW.getTime()),
		).toBe(true);

		// Second tick: the parked rows are out of the window, so the Pro row
		// that sat behind them finally sends.
		const second = await dispatchScheduledInvoiceEmails(NOW);
		expect(second.sent).toBe(1);
		expect(
			(seed.invoices ?? []).find((row) => row.id === "inv-pro")?.status,
		).toBe("unpaid");
	});

	it("auditor #3: parks a non-deliverable row with a NULL schedule_version too", async () => {
		const freeOwner = "owner-free";
		const seed: FakeTables = {
			workspaces: [
				{ id: "ws-free", owner_id: freeOwner, name: "Free" },
				{ id: WS, owner_id: OWNER, name: "Pro" },
			],
			workspace_members: [
				{ workspace_id: "ws-free", user_id: freeOwner, role: "owner" },
				{ workspace_id: WS, user_id: OWNER, role: "owner" },
			],
			account_entitlements: [
				entitlement({ owner_id: freeOwner, plan: "free" }),
				entitlement(),
			],
			invoices: [
				scheduledRow({
					id: "inv-free-null",
					workspace_id: "ws-free",
					user_id: freeOwner,
					// A manually-edited row with no lease version.
					schedule_version: null,
					scheduled_at: "2026-12-04T07:00:00.000Z",
				}),
				scheduledRow({
					id: "inv-pro",
					scheduled_at: "2026-12-04T08:30:00.000Z",
				}),
			],
			invoice_delivery_events: [],
			invoice_audit_log: [],
		};
		wire(seed);

		const result = await dispatchScheduledInvoiceEmails(NOW);

		// The null-version Free row is parked forward (alternate scheduled_at
		// guard) instead of holding a window slot forever, so the Pro row behind
		// it sends on this same tick.
		const parked = (seed.invoices ?? []).find(
			(row) => row.id === "inv-free-null",
		);
		expect(Date.parse(String(parked?.scheduled_at))).toBeGreaterThan(
			NOW.getTime(),
		);
		expect(result.sent).toBe(1);
		expect(
			(seed.invoices ?? []).find((row) => row.id === "inv-pro")?.status,
		).toBe("unpaid");
	});
});
