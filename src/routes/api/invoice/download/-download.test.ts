import { afterEach, describe, expect, it, vi } from "vitest";
import { renderInvoicePdf } from "#/server/pdf";
import { getInvoiceByToken } from "#/server/public-invoice-repository";
import { handle } from "./$id";

vi.mock("#/server/public-invoice-repository", () => ({
	getInvoiceByToken: vi.fn(),
}));
vi.mock("#/server/pdf", () => ({ renderInvoicePdf: vi.fn() }));
// Security M-1: the limiter is mocked here (its own suite covers the decision);
// `safeErrorDetails`/`getClientIp` stay real.
vi.mock("#/server/http-security", async () => {
	const actual = await vi.importActual<typeof import("#/server/http-security")>(
		"#/server/http-security",
	);
	return {
		...actual,
		consumeTokenAndIpRateLimit: vi.fn(async () => true),
	};
});
vi.mock("#/server/supabase", () => ({
	getSupabaseAdminClient: vi.fn(() => ({})),
}));

afterEach(() => {
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

function downloadRequest(token = "public-token") {
	return new Request(`http://invoicly.test/api/invoice/download/${token}`);
}

describe("public invoice PDF route", () => {
	it("does not write the bearer token to failure logs", async () => {
		vi.mocked(getInvoiceByToken).mockResolvedValue({
			id: "invoice-1",
			token: "secret-public-token",
			invoiceNumber: "INV-001",
		} as never);
		vi.mocked(renderInvoicePdf).mockRejectedValue(new Error("render failed"));
		const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

		const response = await handle({
			params: { id: "secret-public-token" },
			request: downloadRequest("secret-public-token"),
		});

		expect(response.status).toBe(503);
		expect(JSON.stringify(errorLog.mock.calls)).not.toContain(
			"secret-public-token",
		);
		expect(errorLog).toHaveBeenCalledWith("PDF download error:", {
			invoiceId: "invoice-1",
			name: "Error",
		});
	});

	it("returns a retryable HTML error instead of a substitute PDF", async () => {
		vi.mocked(getInvoiceByToken).mockResolvedValue({
			id: "invoice-1",
			token: "public-token",
			invoiceNumber: "INV-001",
		} as never);
		vi.mocked(renderInvoicePdf).mockRejectedValue(new Error("render failed"));
		vi.spyOn(console, "error").mockImplementation(() => {});

		const response = await handle({
			params: { id: "public-token" },
			request: downloadRequest(),
		});

		expect(response.status).toBe(503);
		expect(response.headers.get("Content-Type")).toContain("text/html");
		expect(response.headers.get("Content-Disposition")).toBeNull();
		const body = await response.text();
		expect(body).not.toContain("%PDF");
		expect(body).toContain("/api/invoice/download/public-token");
	});

	it("answers 429 and renders nothing when the limiter refuses", async () => {
		const { consumeTokenAndIpRateLimit } = await import(
			"#/server/http-security"
		);
		vi.mocked(consumeTokenAndIpRateLimit).mockResolvedValueOnce(false);

		const response = await handle({
			params: { id: "public-token" },
			request: downloadRequest(),
		});

		expect(response.status).toBe(429);
		expect(response.headers.get("Retry-After")).toBe("60");
		expect(getInvoiceByToken).not.toHaveBeenCalled();
		expect(renderInvoicePdf).not.toHaveBeenCalled();
	});
});
