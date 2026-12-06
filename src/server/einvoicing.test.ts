import { afterEach, describe, expect, it, vi } from "vitest";
import { isEInvoicingEnabled } from "./einvoicing";

/**
 * L1 live-safe: the server reader behind the submission API and the
 * `einvoice_submissions` scheduler job. Default off; either env name enables.
 */

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("server isEInvoicingEnabled", () => {
	it("defaults to off", () => {
		expect(isEInvoicingEnabled()).toBe(false);
	});

	it("turns on for the non-prefixed EINVOICING_ENABLED", () => {
		vi.stubEnv("EINVOICING_ENABLED", "true");
		expect(isEInvoicingEnabled()).toBe(true);
	});

	it("turns on for the client-safe VITE_ mirror too", () => {
		vi.stubEnv("VITE_EINVOICING_ENABLED", "true");
		expect(isEInvoicingEnabled()).toBe(true);
	});

	it("stays off for a falsey value", () => {
		vi.stubEnv("EINVOICING_ENABLED", "false");
		vi.stubEnv("VITE_EINVOICING_ENABLED", "0");
		expect(isEInvoicingEnabled()).toBe(false);
	});
});
