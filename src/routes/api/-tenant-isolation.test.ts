import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * WP3 — cross-tenant (IDOR) probes at the HTTP boundary.
 *
 * The data-layer suite (`src/server/data/tenant-isolation.test.ts`) proves
 * the session-scoped lookups themselves refuse workspace-A rows for
 * workspace-B credentials. What is proven HERE is the route contract those
 * lookups depend on: every id/token-bearing handler resolves its resource
 * through exactly one session-scoped (or token-scoped) function and fails
 * closed when that lookup returns nothing — there is no unscoped fallback
 * read, no identity taken from the body, and no provider side effect on a
 * cross-tenant miss.
 *
 * The repository/data functions are mocked at their seam; their internal
 * scoping is covered by the data-layer suite and the A10_LIVE RLS matrix.
 */

const {
	resendSendSpy,
	getInvoiceUserContextMock,
	getAuthenticatedInvoiceByIdMock,
	recordInvoiceDeliveryEventMock,
	getInvoiceByTokenMock,
	renderInvoicePdfMock,
	sendQueuedEmailsMock,
	submitPublicPaymentClaimMock,
	confirmPaymentClaimMock,
	rejectPaymentClaimMock,
	listPaymentClaimsMock,
} = vi.hoisted(() => ({
	resendSendSpy: vi.fn(
		async (_payload: unknown, _options?: unknown) =>
			({ data: { id: "email-1" }, error: null }) as const,
	),
	getInvoiceUserContextMock: vi.fn(),
	getAuthenticatedInvoiceByIdMock: vi.fn(),
	recordInvoiceDeliveryEventMock: vi.fn(async () => {}),
	getInvoiceByTokenMock: vi.fn(),
	renderInvoicePdfMock: vi.fn(async () => new Uint8Array([1, 2, 3])),
	sendQueuedEmailsMock: vi.fn(async () => ({ sent: 0, skipped: 0 })),
	submitPublicPaymentClaimMock: vi.fn(),
	confirmPaymentClaimMock: vi.fn(),
	rejectPaymentClaimMock: vi.fn(),
	listPaymentClaimsMock: vi.fn(),
}));

vi.mock("#/server/invoice-repository", () => ({
	getInvoiceUserContext: getInvoiceUserContextMock,
	getAuthenticatedInvoiceById: getAuthenticatedInvoiceByIdMock,
	recordInvoiceDeliveryEvent: recordInvoiceDeliveryEventMock,
}));
vi.mock("#/server/public-invoice-repository", () => ({
	getInvoiceByToken: getInvoiceByTokenMock,
	submitPublicPaymentClaim: submitPublicPaymentClaimMock,
}));
vi.mock("#/server/data/payment-claims", () => ({
	confirmPaymentClaim: confirmPaymentClaimMock,
	rejectPaymentClaim: rejectPaymentClaimMock,
	listPaymentClaims: listPaymentClaimsMock,
}));
vi.mock("#/server/data/reminders-send-queue", () => ({
	sendQueuedEmails: sendQueuedEmailsMock,
}));
vi.mock("#/server/env", () => ({
	getServerEnv: (key: string) =>
		key === "RESEND_API_KEY" ? "re_test_key" : `${key}@invoicly.test`,
}));
vi.mock("#/server/pdf", () => ({
	renderInvoicePdf: renderInvoicePdfMock,
}));
// The download route instantiates the admin client for the rate limiter; no
// real client is configured in tests, so an empty one is returned and the
// limiter itself is stubbed open below.
vi.mock("#/server/supabase", () => ({
	getSupabaseAdminClient: vi.fn(() => ({})),
}));
// M2: the send route resolves the session workspace and requires the owner's
// `delivery` capability. Tenancy here is pinned by the repository lookup, so the
// gate is stubbed open; the gate has its own suites.
vi.mock("#/server/data/workspaces", async () => {
	const actual = await vi.importActual<
		typeof import("#/server/data/workspaces")
	>("#/server/data/workspaces");
	return {
		...actual,
		resolveActiveWorkspaceId: vi.fn(async () => "ws-b"),
	};
});
vi.mock("#/server/delivery-gate", async () => {
	const actual = await vi.importActual<typeof import("#/server/delivery-gate")>(
		"#/server/delivery-gate",
	);
	return {
		...actual,
		requireDeliveryCapability: vi.fn(async () => ({
			capability: "delivery",
			planId: "pro",
			status: "active",
			entitlement: null,
			capabilities: ["delivery"],
		})),
	};
});
vi.mock("resend", () => ({
	Resend: class {
		emails = { send: resendSendSpy };
	},
}));
// Security M-1: the send/download routes now consume a DB-backed limiter. These
// probes exercise tenancy, not the limiter (it has its own focused tests), so
// the two consumers are stubbed open while `getClientIp`/`safeErrorDetails`
// stay real.
vi.mock("#/server/http-security", async () => {
	const actual = await vi.importActual<typeof import("#/server/http-security")>(
		"#/server/http-security",
	);
	return {
		...actual,
		consumeUserAndWorkspaceRateLimit: vi.fn(async () => true),
		consumeTokenAndIpRateLimit: vi.fn(async () => true),
	};
});

import { handle as handleClaimAction } from "./invoice/claims/$id";
import { handle as handleClaimsList } from "./invoice/claims.index";
import { handle as handleDownload } from "./invoice/download/$id";
import { handle as handlePublicClaim } from "./invoice/public/claim";
import { handle as handleSend } from "./invoice/send/$id";
import { handle as handleSendQueue } from "./reminders/send-queue";

beforeEach(() => {
	vi.clearAllMocks();
});

const WORKSPACE_B_CONTEXT = { client: {}, userId: "user-b" };

function sendRequest(invoiceId: string) {
	return new Request(`http://invoicly.test/api/invoice/send/${invoiceId}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ to: "client@example.test" }),
	});
}

describe("POST /api/invoice/send/$id — cross-tenant id swap", () => {
	it("answers 404 with no email or side effects when the session-scoped lookup misses", async () => {
		// Workspace B posts workspace A's invoice id. The scoped repository
		// lookup returns null for a foreign id (proven in the data-layer
		// suite); the route must fail closed with nothing else touched.
		getInvoiceUserContextMock.mockResolvedValue(WORKSPACE_B_CONTEXT);
		getAuthenticatedInvoiceByIdMock.mockResolvedValue(null);

		const response = await handleSend({
			params: { id: "inv-a" },
			request: sendRequest("inv-a"),
		});

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({
			ok: false,
			error: "Invoice not found.",
		});
		expect(resendSendSpy).not.toHaveBeenCalled();
		expect(recordInvoiceDeliveryEventMock).not.toHaveBeenCalled();
		expect(renderInvoicePdfMock).not.toHaveBeenCalled();
	});

	it("resolves the resource only through the path id + session context — never the body", async () => {
		const context = WORKSPACE_B_CONTEXT;
		getInvoiceUserContextMock.mockResolvedValue(context);
		getAuthenticatedInvoiceByIdMock.mockResolvedValue({
			id: "inv-b",
			token: "token-b",
			invoiceNumber: "INV-2026-0002",
			customerName: "Beta Ltd",
			documentType: "standard",
			updatedAt: 1_700_000_000_000,
			// Ordinary issued invoice (line items + delivered): keeps the send
			// route's B2 customer gate out of the way so this probe still
			// isolates id resolution — the gate itself is pinned in
			// -send-gate.test.ts.
			lineItems: [{ id: "li-1", name: "Service", quantity: 1, price: 100 }],
			deliveredAt: 1_700_000_000_000,
		});

		// A forged identity/resource hint in the body must not steer the lookup.
		const forged = new Request("http://invoicly.test/api/invoice/send/inv-b", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				to: "client@example.test",
				id: "inv-a",
				invoiceId: "inv-a",
				workspaceId: "ws-a",
				userId: "user-a",
			}),
		});
		const response = await handleSend({
			params: { id: "inv-b" },
			request: forged,
		});

		expect(response.status).toBe(200);
		expect(getAuthenticatedInvoiceByIdMock).toHaveBeenCalledWith(
			"inv-b",
			context,
		);
		expect(getAuthenticatedInvoiceByIdMock).toHaveBeenCalledTimes(1);
	});
});

describe("GET /api/invoice/download/$id — public token boundary", () => {
	it("answers 404 and renders nothing for an unknown/foreign token", async () => {
		getInvoiceByTokenMock.mockResolvedValue(null);

		const response = await handleDownload({
			params: { id: "no-such-token" },
			request: new Request(
				"http://invoicly.test/api/invoice/download/no-such-token",
			),
		});

		expect(response.status).toBe(404);
		expect(renderInvoicePdfMock).not.toHaveBeenCalled();
	});

	it("keys the download on the share token only — no session or workspace handle exists", async () => {
		getInvoiceByTokenMock.mockResolvedValue({
			id: "inv-a",
			invoiceNumber: "INV-2026-0001",
			token: "pub-token-a",
		});

		const response = await handleDownload({
			params: { id: encodeURIComponent("pub-token-a") },
			request: new Request(
				"http://invoicly.test/api/invoice/download/pub-token-a",
			),
		});

		expect(response.status).toBe(200);
		// The handler has exactly one dependency: token → invoice. No
		// session context, workspace id or user id can be supplied.
		expect(getInvoiceByTokenMock).toHaveBeenCalledWith("pub-token-a");
		expect(getInvoiceByTokenMock).toHaveBeenCalledTimes(1);
	});
});

describe("POST /api/reminders/send-queue — session-derived tenancy", () => {
	it("401s without a session and never drains any queue", async () => {
		getInvoiceUserContextMock.mockResolvedValue(null);

		const response = await handleSendQueue({
			request: new Request("http://invoicly.test/api/reminders/send-queue", {
				method: "POST",
			}),
		});

		expect(response.status).toBe(401);
		expect(sendQueuedEmailsMock).not.toHaveBeenCalled();
	});

	it("passes only the session client + user into the queue drain (body is ignored)", async () => {
		const context = WORKSPACE_B_CONTEXT;
		getInvoiceUserContextMock.mockResolvedValue(context);

		const forged = new Request(
			"http://invoicly.test/api/reminders/send-queue",
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ userId: "user-a", workspaceId: "ws-a" }),
			},
		);
		const response = await handleSendQueue({ request: forged });

		expect(response.status).toBe(200);
		expect(sendQueuedEmailsMock).toHaveBeenCalledWith(
			context.client,
			context.userId,
		);
	});
});

describe("POST /api/invoice/public/claim — token-only public boundary", () => {
	function claimRequest(body: Record<string, unknown>) {
		return new Request("http://invoicly.test/api/invoice/public/claim", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	}

	it("ignores any workspace/invoice id in the body — only the token reaches the repository", async () => {
		submitPublicPaymentClaimMock.mockResolvedValue({
			ok: true,
			duplicate: false,
		});

		const response = await handlePublicClaim({
			request: claimRequest({
				token: "pub-token-a",
				amount: 5000,
				// Forged tenancy handles must not be forwarded.
				workspaceId: "ws-b",
				invoiceId: "inv-b",
				userId: "user-b",
			}),
		});

		expect(response.status).toBe(200);
		expect(submitPublicPaymentClaimMock).toHaveBeenCalledTimes(1);
		const [token, input] = submitPublicPaymentClaimMock.mock.calls[0] as [
			string,
			Record<string, unknown>,
			unknown,
		];
		expect(token).toBe("pub-token-a");
		expect(input).toMatchObject({ amount: 5000 });
		expect(input).not.toHaveProperty("workspaceId");
		expect(input).not.toHaveProperty("invoiceId");
	});

	it("404s for an unknown/foreign token with nothing else touched", async () => {
		submitPublicPaymentClaimMock.mockResolvedValue({
			ok: false,
			reason: "not_found",
		});

		const response = await handlePublicClaim({
			request: claimRequest({ token: "no-such-token", amount: 5000 }),
		});

		expect(response.status).toBe(404);
	});
});

describe("POST /api/invoice/claims/$id — session-derived tenancy", () => {
	it("resolves the claim only through the path id + session context — never the body", async () => {
		getInvoiceUserContextMock.mockResolvedValue(WORKSPACE_B_CONTEXT);
		confirmPaymentClaimMock.mockResolvedValue({
			ok: true,
			duplicate: false,
			invoiceId: "inv-b",
		});

		const forged = new Request(
			"http://invoicly.test/api/invoice/claims/claim-b",
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "confirm",
					claimId: "claim-a",
					workspaceId: "ws-a",
					userId: "user-a",
				}),
			},
		);
		const response = await handleClaimAction({
			request: forged,
			params: { id: "claim-b" },
		});

		expect(response.status).toBe(200);
		expect(confirmPaymentClaimMock).toHaveBeenCalledTimes(1);
		expect(confirmPaymentClaimMock).toHaveBeenCalledWith(
			WORKSPACE_B_CONTEXT.client,
			WORKSPACE_B_CONTEXT.userId,
			"claim-b",
		);
		expect(rejectPaymentClaimMock).not.toHaveBeenCalled();
	});

	it("404s with no settlement when the scoped claim lookup misses", async () => {
		getInvoiceUserContextMock.mockResolvedValue(WORKSPACE_B_CONTEXT);
		confirmPaymentClaimMock.mockRejectedValue(
			new Error("Payment claim not found."),
		);

		const response = await handleClaimAction({
			request: new Request("http://invoicly.test/api/invoice/claims/claim-a", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ action: "confirm" }),
			}),
			params: { id: "claim-a" },
		});

		expect(response.status).toBe(404);
		expect(rejectPaymentClaimMock).not.toHaveBeenCalled();
	});
});

describe("GET /api/invoice/claims — session-scoped claim list", () => {
	it("401s without a session and reads nothing", async () => {
		getInvoiceUserContextMock.mockResolvedValue(null);

		const response = await handleClaimsList({
			request: new Request(
				"http://invoicly.test/api/invoice/claims?invoiceId=inv-a",
			),
		});

		expect(response.status).toBe(401);
		expect(listPaymentClaimsMock).not.toHaveBeenCalled();
	});

	it("scopes the read to the session client + user and the requested invoice", async () => {
		getInvoiceUserContextMock.mockResolvedValue(WORKSPACE_B_CONTEXT);
		listPaymentClaimsMock.mockResolvedValue([]);

		const response = await handleClaimsList({
			request: new Request(
				"http://invoicly.test/api/invoice/claims?invoiceId=inv-a",
			),
		});

		expect(response.status).toBe(200);
		// The scoped repository returns [] for a foreign invoice id; the route
		// never widens the lookup or supplies a tenant handle from the query.
		expect(listPaymentClaimsMock).toHaveBeenCalledWith(
			WORKSPACE_B_CONTEXT.client,
			WORKSPACE_B_CONTEXT.userId,
			"inv-a",
		);
	});
});
