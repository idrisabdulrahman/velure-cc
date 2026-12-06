import { afterEach, describe, expect, it, vi } from "vitest";
import { isEInvoicingEnabled, parseFeatureFlag } from "./flag";

/**
 * L1 live-safe: the e-invoicing / NRS mock surface is behind one flag that
 * defaults OFF. These pin the default and the parser the whole surface uses.
 */

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("parseFeatureFlag", () => {
	it("accepts the common truthy spellings", () => {
		for (const value of ["1", "true", "TRUE", " yes ", "On"]) {
			expect(parseFeatureFlag(value), value).toBe(true);
		}
	});

	it("treats everything else (including undefined) as off", () => {
		for (const value of [undefined, null, "", "0", "false", "off", "no"]) {
			expect(parseFeatureFlag(value), String(value)).toBe(false);
		}
	});
});

describe("EINVOICING_ENABLED client flag", () => {
	it("is disabled by default", () => {
		expect(isEInvoicingEnabled()).toBe(false);
	});

	it("only turns on for a truthy VITE_EINVOICING_ENABLED", () => {
		vi.stubEnv("VITE_EINVOICING_ENABLED", "true");
		expect(isEInvoicingEnabled()).toBe(true);

		vi.stubEnv("VITE_EINVOICING_ENABLED", "false");
		expect(isEInvoicingEnabled()).toBe(false);
	});
});
