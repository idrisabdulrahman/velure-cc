import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * M4 — the static FX table must be gone for good.
 *
 * The editor used to carry a hardcoded `NGN_PER_CURRENCY` table (USD 1500,
 * GBP 1900) and a `convertAmount` helper in the details sheet. That is a second
 * money authority; M4 removes it. This contract fails if either identifier
 * returns to the sheet.
 */

const sheet = readFileSync(
	new URL("./invoice-details-sheet.tsx", import.meta.url),
	"utf8",
);

describe("details sheet currency contract", () => {
	it("has no static conversion table and never rewrites line prices on currency change", () => {
		expect(sheet).not.toContain("NGN_PER_CURRENCY");
		expect(sheet).not.toContain("convertAmount");

		const updateCurrency = sheet.slice(
			sheet.indexOf("const updateCurrency"),
			sheet.indexOf("const patchDraft"),
		);
		expect(updateCurrency).not.toContain("lineItems");
		expect(updateCurrency).not.toContain("item.price");
		expect(updateCurrency).not.toContain(".map(");
	});

	it("reads the one shared currency list and states how the rate is captured", () => {
		expect(sheet).toContain("SUPPORTED_INVOICE_CURRENCIES");
		expect(sheet).toContain("live NGN rate is captured");
		expect(sheet).toContain("rate captured at issue");
	});
});
