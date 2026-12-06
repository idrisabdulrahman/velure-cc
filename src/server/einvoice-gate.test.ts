import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * L1 live-safe: both submission endpoints refuse while e-invoicing is off, and
 * keep their original behaviour once the flag is on.
 */

const getInvoiceUserContext = vi.fn();
const queueInvoiceSubmission = vi.fn();
const getInvoiceSubmissionGuidance = vi.fn();
const dispatchDueInvoiceSubmissions = vi.fn();

vi.mock("#/server/invoice-repository", () => ({
	getInvoiceUserContext: (...args: unknown[]) => getInvoiceUserContext(...args),
}));
vi.mock("#/server/data/einvoice-submissions", () => ({
	queueInvoiceSubmission: (...args: unknown[]) =>
		queueInvoiceSubmission(...args),
	getInvoiceSubmissionGuidance: (...args: unknown[]) =>
		getInvoiceSubmissionGuidance(...args),
	dispatchDueInvoiceSubmissions: (...args: unknown[]) =>
		dispatchDueInvoiceSubmissions(...args),
}));

import { handleGet, handleSubmit } from "#/routes/api/invoice/submission/$id";
import { handleScheduledSubmissions } from "#/routes/api/invoice/submissions/scheduled";

const ID = "00000000-0000-0000-0000-000000000000";

function request(method = "POST") {
	return new Request("http://localhost/api/invoice/submission/" + ID, {
		method,
	});
}

afterEach(() => {
	vi.unstubAllEnvs();
	vi.clearAllMocks();
});

describe("submission API is gated by EINVOICING_ENABLED (default off)", () => {
	it("POST refuses with a generic 404 and never touches the queue", async () => {
		const response = await handleSubmit({
			request: request(),
			params: { id: ID },
		});

		expect(response.status).toBe(404);
		const body = (await response.json()) as { ok: boolean; error: string };
		expect(body.ok).toBe(false);
		const text = JSON.stringify(body).toLowerCase();
		expect(text).not.toContain("mock");
		expect(text).not.toContain("sandbox");
		expect(text).not.toContain("nrs");
		expect(getInvoiceUserContext).not.toHaveBeenCalled();
		expect(queueInvoiceSubmission).not.toHaveBeenCalled();
	});

	it("GET refuses with a generic 404 and never reads guidance", async () => {
		const response = await handleGet({
			request: request("GET"),
			params: { id: ID },
		});

		expect(response.status).toBe(404);
		expect(getInvoiceSubmissionGuidance).not.toHaveBeenCalled();
	});

	it("scheduled trigger refuses and never dispatches", async () => {
		const response = await handleScheduledSubmissions({ request: request() });

		expect(response.status).toBe(404);
		expect(dispatchDueInvoiceSubmissions).not.toHaveBeenCalled();
	});

	it("POST proceeds past the gate once enabled", async () => {
		vi.stubEnv("EINVOICING_ENABLED", "true");
		// No session → the handler's own auth branch answers 401, proving the
		// flag check no longer short-circuits it.
		getInvoiceUserContext.mockResolvedValue(null);

		const response = await handleSubmit({
			request: request(),
			params: { id: ID },
		});

		expect(response.status).toBe(401);
		expect(getInvoiceUserContext).toHaveBeenCalledTimes(1);
	});
});
