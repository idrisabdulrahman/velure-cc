import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * L1 live-safe: the `einvoice_submissions` scheduler job is a recorded no-op
 * while the flag is off, and dispatches once it is on.
 */

const dispatchDueInvoiceSubmissions = vi.fn(async (_options?: unknown) => ({
	processed: 0,
	queued: 0,
	completed: 0,
	rejected: 0,
	manualReview: 0,
	skipped: 0,
}));

vi.mock("./data/einvoice-submissions", () => ({
	dispatchDueInvoiceSubmissions: (options?: unknown) =>
		dispatchDueInvoiceSubmissions(options),
}));

import { SCHEDULER_JOBS } from "./scheduler";

const job = SCHEDULER_JOBS.find(
	(entry) => entry.name === "einvoice_submissions",
);
if (!job) throw new Error("einvoice_submissions job is missing");

const context = { admin: {} as never, now: new Date("2026-12-06T00:00:00Z") };

afterEach(() => {
	vi.unstubAllEnvs();
	vi.clearAllMocks();
});

describe("einvoice_submissions scheduler job", () => {
	it("no-ops while e-invoicing is off (default)", async () => {
		const result = await job.run(context);

		expect(result).toEqual({ skipped: "e_invoicing_disabled" });
		expect(dispatchDueInvoiceSubmissions).not.toHaveBeenCalled();
	});

	it("dispatches once the flag is on", async () => {
		vi.stubEnv("EINVOICING_ENABLED", "true");

		await job.run(context);

		expect(dispatchDueInvoiceSubmissions).toHaveBeenCalledTimes(1);
	});
});
