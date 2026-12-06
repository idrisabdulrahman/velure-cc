import { describe, expect, it, vi } from "vitest";

const { resendSendSpy } = vi.hoisted(() => ({
	resendSendSpy: vi.fn(
		async (_payload: unknown, _options?: unknown) =>
			({ data: { id: "email-1" }, error: null }) as const,
	),
}));

vi.mock("#/server/invoice-repository", () => ({
	getInvoiceUserContext: vi.fn(async () => ({ client: {}, userId: "user-1" })),
	getAuthenticatedInvoiceById: vi.fn(async () => ({
		id: "inv-1",
		token: "share-token",
		invoiceNumber: "INV-2026-0001",
		customerName: "Acme Ltd",
		documentType: "standard",
		updatedAt: 1_700_000_000_000,
		// Ordinary issued invoice: line items keep the send-route B2 gate
		// derivation cheap, deliveredAt keeps it out of Draft (the gate only
		// rejects customer-less drafts — see -send-gate.test.ts).
		lineItems: [{ id: "li-1", name: "Service", quantity: 1, price: 100 }],
		deliveredAt: 1_700_000_000_000,
	})),
	// The delivery event + invoice send audit row fail after the email
	// already committed (G1 non-atomicity, finding 4).
	recordInvoiceDeliveryEvent: vi.fn(async () => {
		throw new Error("audit insert refused");
	}),
}));
vi.mock("#/server/env", () => ({
	getServerEnv: (key: string) =>
		key === "RESEND_API_KEY" ? "re_test_key" : `${key}@invoicly.test`,
}));
// M2: the route resolves the session workspace and requires the owner's
// `delivery` capability. These tests exercise the send/error path, so the gate
// is stubbed open here; the gate itself is covered by delivery-gate.test.ts and
// -send-gate.test.ts.
vi.mock("#/server/data/workspaces", async () => {
	const actual = await vi.importActual<
		typeof import("#/server/data/workspaces")
	>("#/server/data/workspaces");
	return {
		...actual,
		resolveActiveWorkspaceId: vi.fn(async () => "ws-1"),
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
vi.mock("#/server/pdf", () => ({
	renderInvoicePdf: vi.fn(async () => new Uint8Array([1, 2, 3])),
}));
vi.mock("resend", () => ({
	Resend: class {
		emails = { send: resendSendSpy };
	},
}));
// Security M-1: the route's DB-backed limiter is stubbed open here; the
// idempotency and error paths are what these probes pin.
vi.mock("#/server/http-security", async () => {
	const actual = await vi.importActual<typeof import("#/server/http-security")>(
		"#/server/http-security",
	);
	return {
		...actual,
		consumeUserAndWorkspaceRateLimit: vi.fn(async () => true),
	};
});

import { getInvoiceUserContext } from "#/server/invoice-repository";
import { handle, providerErrorMessage } from "./$id";

describe("invoice email errors", () => {
	it("does not expose provider response details", () => {
		expect(
			providerErrorMessage(
				new Error("API key invalid for account buyer@example.com"),
			),
		).toBe("Email could not be sent. Retry or use the share/download options.");
	});
});

describe("POST /api/invoice/send/$id (G1 audit non-atomicity)", () => {
	function sendRequest() {
		return new Request("http://invoicly.test/api/invoice/send/inv-1", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ to: "client@example.com" }),
		});
	}

	it("still answers 200 when the audit write fails after the send committed", async () => {
		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		// A 500 here would make the UI retry and re-send an email that was
		// already delivered; the route reports success and logs the gap.
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			ok: true,
			id: "email-1",
			token: "share-token",
		});
		expect(getInvoiceUserContext).toHaveBeenCalledTimes(1);
	});

	it("retries reuse the same provider idempotency key even when updatedAt moves", async () => {
		resendSendSpy.mockClear();
		const { getAuthenticatedInvoiceById } = await import(
			"#/server/invoice-repository"
		);
		const base = {
			id: "inv-1",
			token: "share-token",
			invoiceNumber: "INV-2026-0001",
			customerName: "Acme Ltd",
			documentType: "standard",
			createdAt: 1_600_000_000_000,
			lineItems: [{ id: "li-1", name: "Service", quantity: 1, price: 100 }],
			deliveredAt: 1_700_000_000_000,
		};
		// M-1: the token mint and the `sent` event both bump `updated_at`. The
		// idempotency key must key on an immutable identity, so a genuine retry
		// reuses it instead of re-keying (which would double-email).
		vi.mocked(getAuthenticatedInvoiceById).mockResolvedValueOnce({
			...base,
			updatedAt: 1_700_000_000_000,
		} as never);
		vi.mocked(getAuthenticatedInvoiceById).mockResolvedValueOnce({
			...base,
			updatedAt: 1_700_000_999_999,
		} as never);

		await handle({ params: { id: "inv-1" }, request: sendRequest() });
		await handle({ params: { id: "inv-1" }, request: sendRequest() });

		const keys = resendSendSpy.mock.calls.map(
			([, options]) =>
				(options as { idempotencyKey?: string } | undefined)?.idempotencyKey,
		);
		expect(keys).toHaveLength(2);
		expect(keys[0]).toMatch(/^invoice-email-[0-9a-f]{64}$/);
		expect(keys[1]).toBe(keys[0]);
	});

	it("answers 429 and sends nothing when the send limiter refuses", async () => {
		resendSendSpy.mockClear();
		const { consumeUserAndWorkspaceRateLimit } = await import(
			"#/server/http-security"
		);
		vi.mocked(consumeUserAndWorkspaceRateLimit).mockResolvedValueOnce(false);

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});

		// Security M-1: the refusal is mapped to 429 with the window's
		// Retry-After, and no provider call is made.
		expect(response.status).toBe(429);
		expect(response.headers.get("Retry-After")).toBe("600");
		expect(resendSendSpy).not.toHaveBeenCalled();
	});

	it("uses the correction document type in the email subject and body", async () => {
		const { getAuthenticatedInvoiceById } = await import(
			"#/server/invoice-repository"
		);
		vi.mocked(getAuthenticatedInvoiceById).mockResolvedValueOnce({
			id: "inv-1",
			token: "share-token",
			invoiceNumber: "DN-2026-0001",
			customerName: "Acme Ltd",
			documentType: "debit_note",
			updatedAt: 1_700_000_000_000,
			lineItems: [{ id: "li-1", name: "Service", quantity: 1, price: 100 }],
			deliveredAt: 1_700_000_000_000,
		} as never);

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});
		expect(response.status).toBe(200);
		const payload = resendSendSpy.mock.calls.at(-1)?.[0] as {
			subject?: string;
			text?: string;
		};
		expect(payload.subject).toContain("Debit note DN-2026-0001");
		expect(payload.text).toContain("debit note DN-2026-0001");
	});

	it("includes the amount, due date and PO in the email body (issue #3)", async () => {
		const { getAuthenticatedInvoiceById } = await import(
			"#/server/invoice-repository"
		);
		vi.mocked(getAuthenticatedInvoiceById).mockResolvedValueOnce({
			id: "inv-1",
			token: "share-token",
			invoiceNumber: "INV-2026-0002",
			customerName: "Acme Ltd",
			documentType: "standard",
			currency: "NGN",
			dateFormat: "ng",
			total: 155_000,
			dueDate: "2026-02-01",
			customerPoNumber: "PO-7788",
			updatedAt: 1_700_000_000_000,
			lineItems: [{ id: "li-1", name: "Service", quantity: 1, price: 100 }],
			deliveredAt: 1_700_000_000_000,
		} as never);

		const response = await handle({
			params: { id: "inv-1" },
			request: sendRequest(),
		});
		expect(response.status).toBe(200);

		const payload = resendSendSpy.mock.calls.at(-1)?.[0] as {
			text?: string;
			html?: string;
		};
		expect(payload.text).toContain("Amount:");
		expect(payload.text).toContain("Due date:");
		expect(payload.text).toContain("PO-7788");
		expect(payload.html).toContain("PO-7788");
		expect(payload.html).toContain("Due date:");
	});
});
