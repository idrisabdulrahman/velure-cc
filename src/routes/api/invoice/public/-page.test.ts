import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Security M-1 — GET/POST /api/invoice/public/$token.
 *
 * The repository seams are mocked (their own suites cover the token read); what
 * is pinned here is the route contract: the DB-backed limiter runs before any
 * repository work, a refusal is a 429 with a Retry-After, and the handlers stay
 * GET/POST only.
 */

const {
	getPublicInvoicePageMock,
	recordPublicInvoiceViewMock,
	consumeTokenAndIpRateLimitMock,
} = vi.hoisted(() => ({
	getPublicInvoicePageMock: vi.fn(),
	recordPublicInvoiceViewMock: vi.fn(),
	consumeTokenAndIpRateLimitMock: vi.fn(async () => true),
}));

vi.mock("#/server/public-invoice-repository", () => ({
	getPublicInvoicePage: getPublicInvoicePageMock,
	recordPublicInvoiceView: recordPublicInvoiceViewMock,
}));
vi.mock("#/server/supabase", () => ({
	getSupabaseAdminClient: vi.fn(() => ({})),
}));
vi.mock("#/server/http-security", async () => {
	const actual = await vi.importActual<typeof import("#/server/http-security")>(
		"#/server/http-security",
	);
	return {
		...actual,
		consumeTokenAndIpRateLimit: consumeTokenAndIpRateLimitMock,
	};
});

import { get, handlers, post } from "./$token";

afterEach(() => vi.clearAllMocks());

function request(method = "GET") {
	return new Request("http://invoicly.test/api/invoice/public/tok-a", {
		method,
	});
}

describe("public invoice page route", () => {
	it("registers GET and POST", () => {
		expect(handlers).toHaveProperty("GET");
		expect(handlers).toHaveProperty("POST");
	});

	it("serves the page when the limiter allows", async () => {
		getPublicInvoicePageMock.mockResolvedValue({
			invoice: { id: "inv-a", invoiceNumber: "INV-1" },
			paymentContext: null,
			paymentHistory: [],
			bachsCheckoutAvailable: false,
		});

		const response = await get({
			request: request(),
			params: { token: "tok-a" },
		});

		expect(response.status).toBe(200);
		expect(consumeTokenAndIpRateLimitMock).toHaveBeenCalledTimes(1);
		expect(getPublicInvoicePageMock).toHaveBeenCalledWith("tok-a");
	});

	it("answers 429 before any repository read when the limiter refuses", async () => {
		consumeTokenAndIpRateLimitMock.mockResolvedValueOnce(false);

		const response = await get({
			request: request(),
			params: { token: "tok-a" },
		});

		expect(response.status).toBe(429);
		expect(response.headers.get("Retry-After")).toBe("60");
		expect(getPublicInvoicePageMock).not.toHaveBeenCalled();
	});

	it("rate-limits the view stamp too", async () => {
		consumeTokenAndIpRateLimitMock.mockResolvedValueOnce(false);

		const response = await post({
			request: request("POST"),
			params: { token: "tok-a" },
		});

		expect(response.status).toBe(429);
		expect(recordPublicInvoiceViewMock).not.toHaveBeenCalled();
	});
});
