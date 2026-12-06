import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * WP6 audit round-1 — B2 on `POST /api/invoice/send/:id`.
 *
 * The route derives a Draft invoice out of Draft the moment the provider
 * accepts an email (the `sent` delivery event sets delivered_at → unpaid/
 * overdue), so the customer gate must fire BEFORE the PDF render, the
 * provider call and any delivery event. The invoice is read through the REAL
 * data-layer getter over the in-memory Supabase double
 * (`testing/fake-db.ts`, no RLS, no network), so the "state unchanged"
 * assertions observe the stored row itself; only the session bootstrap and
 * the delivery-event/audit write are stubbed.
 */

const harness = vi.hoisted(() => ({
	userId: "user-a",
	client: null as unknown,
	resendSendSpy: vi.fn(
		async (_payload: unknown, _options?: unknown) =>
			({ data: { id: "email-1" }, error: null }) as const,
	),
	recordDeliveryEventSpy: vi.fn(async () => ({
		ok: true as const,
		deliveryEventId: "delivery-1",
	})),
}));

vi.mock("#/server/invoice-repository", async () => {
	// Real read path: `getAuthenticatedInvoiceById` delegates to the data
	// layer so the route gates on the actual stored row (fake-db), not on a
	// hand-built object.
	const { getById } = await import("#/server/data/invoices");
	return {
		getInvoiceUserContext: vi.fn(async () => ({
			client: harness.client,
			userId: harness.userId,
		})),
		getAuthenticatedInvoiceById: vi.fn(
			async (
				id: string,
				context: {
					client: Parameters<typeof getById>[0];
					userId: string;
				},
			) => getById(context.client, context.userId, id),
		),
		recordInvoiceDeliveryEvent: harness.recordDeliveryEventSpy,
	};
});
vi.mock("#/server/env", () => ({
	getServerEnv: (key: string) =>
		key === "RESEND_API_KEY" ? "re_test_key" : `${key}@invoicly.test`,
}));
// "Mark as sent" writes an audit row through the browser transport; stub it so
// the data-layer call runs in-process.
vi.mock("#/server/data/audit-client", () => ({
	recordInvoiceAudit: vi.fn(async () => undefined),
}));
vi.mock("#/server/pdf", () => ({
	renderInvoicePdf: vi.fn(async () => new Uint8Array([1, 2, 3])),
}));
vi.mock("resend", () => ({
	Resend: class {
		emails = { send: harness.resendSendSpy };
	},
}));

import {
	CUSTOMER_REQUIRED_TO_LEAVE_DRAFT_MESSAGE,
	INVOICE_LINE_CLASSIFICATION_REQUIRED_MESSAGE,
} from "#/features/invoices/customer-gate";
import { markInvoiceSent } from "#/server/data/invoices";
import {
	createFakeSupabase,
	type FakeTables,
} from "#/server/data/testing/fake-db";
import { renderInvoicePdf } from "#/server/pdf";
import { handle } from "./$id";

const USER_A = "user-a";
const WS_A = "ws-a";
const CLIENT_A = "client-a";

function seedTables(invoice: Record<string, unknown>): FakeTables {
	return {
		workspaces: [
			{
				id: WS_A,
				owner_id: USER_A,
				name: "Alpha",
				invoice_number_mode: "prefix",
				invoice_number_prefix: "INV",
				next_invoice_sequence: 5,
			},
		],
		active_workspaces: [{ user_id: USER_A, workspace_id: WS_A }],
		workspace_members: [{ workspace_id: WS_A, user_id: USER_A, role: "owner" }],
		// M2: the delivery gate reads the workspace owner's entitlement.
		account_entitlements: [ownerEntitlement()],
		clients: [
			{
				id: CLIENT_A,
				workspace_id: WS_A,
				owner_id: USER_A,
				name: "Client A",
				email: "client-a@example.test",
			},
		],
		invoices: [invoice],
		invoice_delivery_events: [],
	};
}

/** A pro, active entitlement row for the default owner (`USER_A`). */
function ownerEntitlement(
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		owner_id: USER_A,
		status: "active",
		plan: "pro",
		trial_started_at: null,
		trial_ends_at: null,
		paid_until: "2099-01-01T00:00:00.000Z",
		renewal_reminder_sent_for: null,
		trial_reminder_sent_for: null,
		trial_lapsed_notice_sent_at: null,
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

/** Raw stored row (snake_case) exactly as `getById` maps it back. */
function draftInvoiceRow(overrides: Record<string, unknown> = {}) {
	return {
		id: "inv-1",
		workspace_id: WS_A,
		token: "share-token",
		token_revoked_at: null,
		document_type: "standard",
		invoice_number: "INV-2026-0001",
		customer_name: "Acme Ltd",
		customer_id: null,
		currency: "NGN",
		invoice_type: "one-time",
		issue_date: "2026-01-01",
		// Far-future due date so nothing derives `overdue` from "today".
		due_date: "2099-12-31",
		status: "draft",
		payment_amount: 0,
		paid_at: null,
		payment_reference: null,
		canceled_at: null,
		deleted_at: null,
		delivered_at: null,
		finalized_at: null,
		line_items: [
			{
				id: "li-1",
				name: "Service",
				quantity: 1,
				price: 100,
				unit: "hour",
				vatCategory: "standard",
				classificationCode: "SVC-001",
			},
		],
		compliance: null,
		fiscalization: null,
		reminder: { enabled: true, paused: false, stage: "none" },
		sync: null,
		lifecycle: {},
		notes: null,
		owner_hint: USER_A,
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-06T00:00:00.000Z",
		...overrides,
	};
}

let tables: FakeTables;

function sendRequest() {
	return new Request("http://invoicly.test/api/invoice/send/inv-1", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ to: "client@example.test" }),
	});
}

function seed(row: Record<string, unknown>) {
	tables = seedTables(row);
	harness.client = createFakeSupabase(tables).client;
}

describe("POST /api/invoice/send/$id — B2 customer gate", () => {
	beforeEach(() => {
		// Keeps every probe's "not called / called once" assertions independent
		// (mockClear — implementations from the hoisted factories survive).
		vi.clearAllMocks();
	});

	it("rejects a customer-less draft with 4xx and leaves the stored row unchanged", async () => {
		seed(draftInvoiceRow());
		const rowBefore = {
			...(tables.invoices as Array<Record<string, unknown>>)[0],
		};

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			ok: false,
			error: CUSTOMER_REQUIRED_TO_LEAVE_DRAFT_MESSAGE,
		});
		// No external side effect and no delivery event — the rejection happens
		// before the PDF render, the provider call and the delivery-event write.
		expect(renderInvoicePdf).not.toHaveBeenCalled();
		expect(harness.resendSendSpy).not.toHaveBeenCalled();
		expect(harness.recordDeliveryEventSpy).not.toHaveBeenCalled();
		// State unchanged: the invoice is still the same customer-less Draft
		// (delivered_at untouched → no derivation out of Draft) and no delivery
		// event row exists.
		expect((tables.invoices as Array<Record<string, unknown>>)[0]).toEqual(
			rowBefore,
		);
		expect(tables.invoices?.[0]?.delivered_at).toBeNull();
		expect(tables.invoices?.[0]?.status).toBe("draft");
		expect(tables.invoice_delivery_events).toHaveLength(0);
	});

	it("rejects a draft whose customer id belongs to another workspace", async () => {
		// The forged id points at a client that does not exist in ws-a, so the
		// workspace-scoped lookup inside the gate fails closed.
		seed(draftInvoiceRow({ customer_id: "client-from-elsewhere" }));

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			ok: false,
			error: "Customer not found.",
		});
		expect(harness.resendSendSpy).not.toHaveBeenCalled();
		expect(harness.recordDeliveryEventSpy).not.toHaveBeenCalled();
		expect(tables.invoices?.[0]?.delivered_at).toBeNull();
		expect(tables.invoice_delivery_events).toHaveLength(0);
	});

	it("rejects incomplete line classification as a 400 before email side effects", async () => {
		seed(
			draftInvoiceRow({
				customer_id: CLIENT_A,
				line_items: [
					{
						id: "li-1",
						name: "Service",
						quantity: 1,
						price: 100,
						unit: "hour",
						vatCategory: "standard",
						classificationCode: "",
					},
				],
			}),
		);

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			ok: false,
			error: INVOICE_LINE_CLASSIFICATION_REQUIRED_MESSAGE,
		});
		expect(renderInvoicePdf).not.toHaveBeenCalled();
		expect(harness.resendSendSpy).not.toHaveBeenCalled();
		expect(harness.recordDeliveryEventSpy).not.toHaveBeenCalled();
	});

	it("sends a draft with a linked workspace customer (unchanged success path)", async () => {
		seed(draftInvoiceRow({ customer_id: CLIENT_A }));

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			ok: true,
			id: "email-1",
			token: "share-token",
		});
		expect(renderInvoicePdf).toHaveBeenCalledTimes(1);
		expect(harness.resendSendSpy).toHaveBeenCalledTimes(1);
		expect(harness.recordDeliveryEventSpy).toHaveBeenCalledTimes(1);
		expect(harness.recordDeliveryEventSpy).toHaveBeenCalledWith(
			expect.objectContaining({ userId: USER_A }),
			expect.objectContaining({ invoiceId: "inv-1", status: "sent" }),
		);
	});

	it("still sends a legacy issued invoice that never had a customer", async () => {
		// Non-derived-Draft rows are not an exit from Draft, so the gate stays
		// out of the way (no retro-block on historical invoices).
		seed(
			draftInvoiceRow({
				status: "unpaid",
				delivered_at: "2026-01-05T00:00:00.000Z",
				finalized_at: "2026-01-05T00:00:00.000Z",
			}),
		);

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		expect(response.status).toBe(200);
		expect(harness.resendSendSpy).toHaveBeenCalledTimes(1);
	});
});

describe("POST /api/invoice/send/$id — M2 delivery gate", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	function memberTables(ownerEntitlementRow: Record<string, unknown>) {
		return {
			workspaces: [
				{
					id: WS_A,
					owner_id: "user-owner",
					name: "Alpha",
					invoice_number_mode: "prefix",
					invoice_number_prefix: "INV",
					next_invoice_sequence: 5,
				},
			],
			active_workspaces: [{ user_id: USER_A, workspace_id: WS_A }],
			workspace_members: [
				{ workspace_id: WS_A, user_id: USER_A, role: "member" },
			],
			account_entitlements: [ownerEntitlementRow],
			clients: [
				{
					id: CLIENT_A,
					workspace_id: WS_A,
					owner_id: USER_A,
					name: "Client A",
					email: "client-a@example.test",
				},
			],
			invoices: [draftInvoiceRow({ token: null, customer_id: CLIENT_A })],
			invoice_delivery_events: [],
		} satisfies FakeTables;
	}

	it("refuses a Free (live trial) owner before any side effect", async () => {
		seed(draftInvoiceRow({ token: null, customer_id: CLIENT_A }));
		tables.account_entitlements = [
			ownerEntitlement({
				status: "trial",
				plan: null,
				trial_ends_at: "2099-12-31T00:00:00.000Z",
			}),
		];
		const rowBefore = {
			...(tables.invoices as Array<Record<string, unknown>>)[0],
		};

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			ok: false,
			code: "CAPABILITY_REQUIRED",
			error: expect.stringMatching(/delivery/i),
		});
		expect(renderInvoicePdf).not.toHaveBeenCalled();
		expect(harness.resendSendSpy).not.toHaveBeenCalled();
		expect(harness.recordDeliveryEventSpy).not.toHaveBeenCalled();
		expect((tables.invoices as Array<Record<string, unknown>>)[0]).toEqual(
			rowBefore,
		);
		expect(tables.invoices?.[0]?.token).toBeNull();
	});

	it("mints the public token at first delivery for a Pro owner", async () => {
		seed(draftInvoiceRow({ token: null, customer_id: CLIENT_A }));

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		expect(response.status).toBe(200);
		expect(tables.invoices?.[0]?.token).toMatch(/^pub-[0-9a-f-]{36}$/);
		expect(harness.resendSendSpy).toHaveBeenCalledTimes(1);
	});

	it("delivers with a fresh token when the stored token is revoked", async () => {
		seed(
			draftInvoiceRow({
				token: "revoked-token",
				token_revoked_at: "2026-01-02T00:00:00.000Z",
				customer_id: CLIENT_A,
			}),
		);

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		expect(response.status).toBe(200);
		// A revoked token is a dead link: the route mints a fresh one instead of
		// sending the dead link, and the revoked marker is cleared.
		expect(tables.invoices?.[0]?.token).toMatch(/^pub-[0-9a-f-]{36}$/);
		expect(tables.invoices?.[0]?.token).not.toBe("revoked-token");
		expect(tables.invoices?.[0]?.token_revoked_at).toBeNull();
		expect(harness.resendSendSpy).toHaveBeenCalledTimes(1);
	});

	it("allows a member acting on a Pro workspace and denies a member of a Free one", async () => {
		// The acting session is a MEMBER; the entitlement that governs is the
		// workspace OWNER's, resolved server-side (never the request body).
		tables = memberTables(ownerEntitlement({ owner_id: "user-owner" }));
		harness.client = createFakeSupabase(tables).client;

		const allowed = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});
		expect(allowed.status).toBe(200);
		expect(tables.invoices?.[0]?.token).toMatch(/^pub-/);

		tables = memberTables(
			ownerEntitlement({
				owner_id: "user-owner",
				status: "active",
				plan: "free",
				paid_until: "2099-01-01T00:00:00.000Z",
			}),
		);
		harness.client = createFakeSupabase(tables).client;

		const denied = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});
		expect(denied.status).toBe(403);
		expect(await denied.json()).toMatchObject({
			code: "CAPABILITY_REQUIRED",
		});
		expect(tables.invoices?.[0]?.token).toBeNull();
	});

	it("never changes an existing token on an issued invoice", async () => {
		seed(
			draftInvoiceRow({
				token: "existing-token",
				customer_id: CLIENT_A,
				status: "unpaid",
				delivered_at: "2026-01-05T00:00:00.000Z",
				finalized_at: "2026-01-05T00:00:00.000Z",
			}),
		);

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		expect(response.status).toBe(200);
		expect(tables.invoices?.[0]?.token).toBe("existing-token");
	});
});

describe("M2 — an off-app send stays deliverable", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("Pro: markInvoiceSent mints the link, then send uses it", async () => {
		seed(draftInvoiceRow({ token: null, customer_id: CLIENT_A }));

		await markInvoiceSent(harness.client as never, USER_A, "inv-1");

		const minted = tables.invoices?.[0]?.token as string;
		expect(minted).toMatch(/^pub-[0-9a-f-]{36}$/);
		expect(tables.invoices?.[0]?.status).toBe("unpaid");

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		expect(response.status).toBe(200);
		expect(harness.resendSendSpy).toHaveBeenCalledTimes(1);
		expect(harness.recordDeliveryEventSpy).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				publicUrl: expect.stringContaining(`/i/${minted}`),
			}),
		);
		expect(tables.invoices?.[0]?.token).toBe(minted);
	});

	it("Free: markInvoiceSent records without a link; after upgrade send mints it", async () => {
		seed(draftInvoiceRow({ token: null, customer_id: CLIENT_A }));
		tables.account_entitlements = [
			ownerEntitlement({
				status: "trial",
				plan: null,
				trial_ends_at: "2099-12-31T00:00:00.000Z",
			}),
		];

		await markInvoiceSent(harness.client as never, USER_A, "inv-1");

		// The declaration is recorded (issued), but no live link is created.
		expect(tables.invoices?.[0]?.status).toBe("unpaid");
		expect(tables.invoices?.[0]?.delivered_at).not.toBeNull();
		expect(tables.invoices?.[0]?.token).toBeNull();

		// Upgrade the same workspace owner; the issued token-less row is now
		// deliverable instead of dead-ending.
		tables.account_entitlements = [ownerEntitlement()];

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		expect(response.status).toBe(200);
		expect(tables.invoices?.[0]?.token).toMatch(/^pub-[0-9a-f-]{36}$/);
		expect(harness.resendSendSpy).toHaveBeenCalledTimes(1);
	});

	it("Free: a direct send on a token-less issued row is refused with a stable code", async () => {
		seed(
			draftInvoiceRow({
				token: null,
				customer_id: CLIENT_A,
				status: "unpaid",
				delivered_at: "2026-01-05T00:00:00.000Z",
				finalized_at: "2026-01-05T00:00:00.000Z",
			}),
		);
		tables.account_entitlements = [
			ownerEntitlement({
				status: "trial",
				plan: null,
				trial_ends_at: "2099-12-31T00:00:00.000Z",
			}),
		];

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			code: "CAPABILITY_REQUIRED",
		});
		expect(tables.invoices?.[0]?.token).toBeNull();
	});
});
