import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calculateInvoiceCompliance } from "#/features/compliance/calculate";

/**
 * L1 live-safe scope guard.
 *
 * The flag must gate ONLY the mock/NRS e-invoicing surfaces. Core tax config
 * (VAT/WHT settings, business identity, TIN validation) and the tax engine stay
 * fully available and unchanged. This pins both sides of that line.
 */

const read = (relative: string) =>
	readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const complianceRoute = read("../../routes/settings.compliance.tsx");
const invoiceSheet = read("../invoices/components/invoice-details-sheet.tsx");

function gatedSlice(source: string) {
	const start = source.indexOf("<EInvoicingOnly>");
	const end = source.indexOf("</EInvoicingOnly>", start);
	if (start === -1 || end === -1) {
		throw new Error("EInvoicingOnly block missing");
	}
	return source.slice(start, end);
}

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("e-invoicing gate only hides the mock/NRS surface", () => {
	it("wraps the mock notice and NRS disclaimer in settings.compliance", () => {
		const gated = gatedSlice(complianceRoute);
		expect(gated).toContain("<MockSandboxNotice />");
		expect(gated).toContain("NRS_INFORMATIONAL_DISCLAIMER");
	});

	it("wraps the mock sandbox submission section in the invoice sheet", () => {
		const gated = gatedSlice(invoiceSheet);
		expect(gated).toContain("E-invoicing sandbox");
		expect(gated).toContain("MOCK SANDBOX");
	});

	it("leaves the tax configuration and identity surfaces in place", () => {
		for (const marker of [
			'value: "tax", label: "Tax settings"',
			'value: "identity", label: "Business identity"',
			'aria-label="Business identity"',
			"NIGERIA_VAT_RATE",
			"WITHHOLDING_CATEGORY_OPTIONS",
			"ReadOnlyComplianceItem",
		]) {
			expect(complianceRoute, `missing tax marker: ${marker}`).toContain(
				marker,
			);
		}
	});

	it("keeps VAT/WHT computation identical whether the flag is on or off", () => {
		const input = {
			seller: {
				legalName: "Acme",
				countryCode: "NG" as const,
				taxId: "1234567890",
			},
			buyer: { legalName: "Client", countryCode: "NG" as const },
			sellerTaxStatus: "vat_registered" as const,
			withholding: { category: "professional_fees" as const },
			lineItems: [{ quantity: 2, price: 100_000 }],
		};

		const off = calculateInvoiceCompliance(input);
		vi.stubEnv("VITE_EINVOICING_ENABLED", "true");
		const on = calculateInvoiceCompliance(input);

		expect(off.totalTax).toBe(15_000);
		expect(off.withholdingTaxAmount).toBeGreaterThan(0);
		expect(on).toEqual(off);
	});
});
