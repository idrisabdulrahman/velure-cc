import { beforeEach, describe, expect, it, vi } from "vitest";
import { formatMoney } from "#/features/invoices/format";
import { sendQueuedEmails } from "./reminders-send-queue";
import { createFakeSupabase, type FakeTables } from "./testing/fake-db";

/**
 * Send-time correctness for the reminder template redesign.
 *
 * The queue engine only queues collectible invoices, but money moves between
 * queueing and the drain. These tests prove the drain refuses to send for a
 * paid, canceled, draft or scheduled invoice, and that an open invoice renders
 * the right variant (upcoming vs partial-payment balance) with the correct
 * outstanding amount. `resend` is mocked, so nothing leaves the process.
 */

const { resendSendSpy } = vi.hoisted(() => ({
	resendSendSpy: vi.fn(async (_message: unknown) => ({
		data: { id: "email-1" },
		error: null,
	})),
}));

vi.mock("#/server/env", () => ({
	getServerEnv: (key: string) =>
		key === "RESEND_API_KEY"
			? "re_test_key"
			: key === "SITE_URL"
				? "https://invoicly.cv"
				: "Invoicly <billing@invoicly.test>",
}));
vi.mock("resend", () => ({
	Resend: class {
		emails = { send: resendSendSpy };
	},
}));

const USER_A = "user-a";
const WS_A = "ws-a";
const INV_A = "inv-a";

const NOW = new Date("2026-11-28T12:00:00.000Z");
const SENT_AT = "2026-11-01T00:00:00.000Z";

function workspaceRow() {
	return {
		id: WS_A,
		owner_id: USER_A,
		name: WS_A,
		invoice_number_mode: "prefix",
		invoice_number_prefix: "INV",
		next_invoice_sequence: 1,
		updated_at: "2026-01-01T00:00:00.000Z",
	};
}

function invoiceRow(overrides: Record<string, unknown> = {}) {
	return {
		id: INV_A,
		workspace_id: WS_A,
		token: "pub-token-a",
		token_revoked_at: null,
		document_type: "standard",
		invoice_number: "INV-2026-0001",
		customer_name: "Ada Obi",
		customer_id: null,
		currency: "NGN",
		invoice_type: "one-time",
		issue_date: "2026-11-01",
		due_date: "2026-12-05",
		status: "unpaid",
		payment_amount: 0,
		paid_at: null,
		payment_reference: null,
		canceled_at: null,
		deleted_at: null,
		delivered_at: SENT_AT,
		finalized_at: SENT_AT,
		scheduled_at: null,
		schedule_version: null,
		line_items: [],
		compliance: {
			buyer: { email: "ada@buyer.test" },
			seller: {
				legalName: "Acme Studio Ltd",
				email: "billing@acme.test",
				phone: "+234 800 000 0000",
				address: "12 Marina, Lagos",
			},
			netPayable: 100_000,
		},
		reminder: { enabled: true, paused: false, stage: "none" },
		lifecycle: { sentAt: Date.parse(SENT_AT) },
		notes: null,
		internal_notes: null,
		created_at: SENT_AT,
		updated_at: SENT_AT,
		...overrides,
	};
}

function queuedEvent(stage = "before_due") {
	return {
		id: "evt-a",
		owner_id: USER_A,
		invoice_id: INV_A,
		stage,
		channel: "email",
		scheduled_for: SENT_AT,
		sent_at: null,
		status: "queued",
		error: null,
		meta: null,
		created_at: SENT_AT,
		updated_at: SENT_AT,
	};
}

function seed(
	invoice: Record<string, unknown>,
	event: Record<string, unknown>,
): FakeTables {
	return {
		workspaces: [workspaceRow()],
		active_workspaces: [{ user_id: USER_A, workspace_id: WS_A }],
		workspace_members: [{ workspace_id: WS_A, user_id: USER_A, role: "owner" }],
		invoices: [invoice],
		reminder_events: [event],
		reminder_rules: [],
		reminder_runs: [],
	};
}

function eventRow(tables: FakeTables) {
	return (tables.reminder_events as Array<Record<string, unknown>>)[0];
}

async function drain(tables: FakeTables) {
	const { client } = createFakeSupabase(tables);
	return sendQueuedEmails(client, USER_A, {
		quotaClient: client,
		now: NOW,
		// The delivery gate is covered separately; these tests pin send-time
		// correctness (non-payable refusal + template variants).
		deliveryAllowed: true,
	});
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("sendQueuedEmails — no reminder for a non-payable invoice", () => {
	const closedStates: Array<[string, Record<string, unknown>]> = [
		["paid", { status: "paid", payment_amount: 100_000 }],
		["canceled", { status: "canceled", canceled_at: SENT_AT }],
		[
			"draft",
			{
				status: "draft",
				delivered_at: null,
				finalized_at: null,
				lifecycle: null,
			},
		],
		[
			"scheduled",
			{
				status: "scheduled",
				scheduled_at: "2026-11-29T00:00:00.000Z",
				schedule_version: "v1",
			},
		],
	];

	for (const [label, overrides] of closedStates) {
		it(`does not send a reminder for a ${label} invoice`, async () => {
			const tables = seed(invoiceRow(overrides), queuedEvent("overdue_1"));

			const result = await drain(tables);

			expect(resendSendSpy).not.toHaveBeenCalled();
			expect(result).toEqual({ sent: 0, skipped: 1 });
			expect(eventRow(tables)).toMatchObject({
				status: "skipped",
				error: "Invoice is no longer open for payment.",
			});
		});
	}
});

describe("sendQueuedEmails — open invoices use the right template", () => {
	it("sends the upcoming reminder with the public invoice CTA", async () => {
		const tables = seed(invoiceRow(), queuedEvent("before_due"));

		const result = await drain(tables);

		expect(result).toEqual({ sent: 1, skipped: 0 });
		// Exactly one email per event — no duplicate send.
		expect(resendSendSpy).toHaveBeenCalledTimes(1);
		const message = resendSendSpy.mock.calls[0]?.[0] as {
			subject: string;
			html: string;
			text: string;
		};
		expect(message.subject).toContain("Payment reminder");
		expect(message.subject).toContain("INV-2026-0001");
		expect(message.html).toContain('href="https://invoicly.cv/i/pub-token-a"');
		expect(message.text).toContain("https://invoicly.cv/i/pub-token-a");
		expect(message.html).toContain("Acme Studio Ltd");
		expect(message.html).toContain("billing@acme.test");
	});

	it("sends a partial-payment reminder showing the remaining balance", async () => {
		const tables = seed(
			invoiceRow({ payment_amount: 40_000 }),
			queuedEvent("overdue_1"),
		);

		const result = await drain(tables);

		expect(result).toEqual({ sent: 1, skipped: 0 });
		expect(resendSendSpy).toHaveBeenCalledTimes(1);
		const message = resendSendSpy.mock.calls[0]?.[0] as {
			subject: string;
			html: string;
		};
		expect(message.subject).toContain("Balance reminder");
		expect(message.subject).toContain(formatMoney(60_000, "NGN"));
		const amountDue = message.html.match(
			/Amount due<\/td>\s*<td[^>]*>([^<]+)<\/td>/,
		)?.[1];
		expect(amountDue?.trim()).toBe(formatMoney(60_000, "NGN"));
		expect(message.html).toContain("Amount paid");
	});
});
