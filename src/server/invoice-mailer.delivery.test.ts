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
});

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
});
