import { describe, expect, it } from "vitest";
import { calculateInvoiceCompliance, roundCurrency } from "./calculate";

describe("calculateInvoiceCompliance", () => {
	const lineItems = [{ quantity: 2, price: 100_000 }];

	it("defaults Nigerian VAT-registered sellers to 7.5% VAT", () => {
		const result = calculateInvoiceCompliance({
			seller: { legalName: "Acme", countryCode: "NG", taxId: "1234567890" },
			buyer: { legalName: "Client", countryCode: "NG" },
			sellerTaxStatus: "vat_registered",
			lineItems,
		});

		expect(result.taxTreatment).toBe("exclusive_rate");
		expect(result.taxRate).toBe(7.5);
		expect(result.totalTax).toBe(15_000);
		expect(result.grandTotal).toBe(215_000);
	});

	it("does not auto-charge VAT for below-threshold sellers", () => {
		const result = calculateInvoiceCompliance({
			seller: { legalName: "Small Biz", countryCode: "NG" },
			buyer: { legalName: "Client", countryCode: "NG" },
			sellerTaxStatus: "below_threshold_not_charging_vat",
			lineItems,
		});

		expect(result.taxTreatment).toBe("none");
		expect(result.totalTax).toBe(0);
		expect(result.warnings).not.toContain("domestic_vat_not_applied");
	});

	it("resolves WHT rates from the 2024 rule matrix", () => {
		const result = calculateInvoiceCompliance({
			seller: { legalName: "Acme", countryCode: "NG", taxId: "1234567890" },
			buyer: { legalName: "Client", countryCode: "NG" },
			sellerTaxStatus: "vat_registered",
			withholding: {
				category: "professional_fees",
				recipientEntityType: "corporate",
				recipientResidency: "resident",
			},
			lineItems,
		});

		expect(result.withholding.rate).toBe(5);
		expect(result.withholdingTaxAmount).toBe(10_750);
		expect(result.netPayable).toBe(204_250);
	});

	it("marks migrated legacy WHT presets for review", () => {
		const result = calculateInvoiceCompliance({
			seller: { legalName: "Acme", countryCode: "NG", taxId: "1234567890" },
			buyer: { legalName: "Client", countryCode: "NG" },
			sellerTaxStatus: "vat_registered",
			withholdingTaxPreset: "consultancy_company",
			lineItems,
		});

		expect(result.withholding.mode).toBe("legacy_manual");
		expect(result.warnings).toContain("legacy_wht_mapping");
		expect(result.warnings).toContain("manual_wht_override");
		expect(result.withholding.rate).toBe(10);
	});

	it("rounds decimal VAT and WHT through the same currency boundary", () => {
		const result = calculateInvoiceCompliance({
			seller: { legalName: "Acme", countryCode: "NG", taxId: "1234567890" },
			buyer: { legalName: "Client", countryCode: "NG" },
			sellerTaxStatus: "vat_registered",
			withholding: {
				category: "professional_fees",
				recipientEntityType: "corporate",
				recipientResidency: "resident",
			},
			lineItems: [{ quantity: 1, price: 1.005 }],
		});

		expect(result.subtotal).toBe(1.01);
		expect(result.totalTax).toBe(0.08);
		expect(result.grandTotal).toBe(1.09);
		expect(result.withholdingTaxAmount).toBe(0.05);
		expect(result.netPayable).toBe(1.04);
	});
});

describe("calculateInvoiceCompliance discounts", () => {
	const base = {
		seller: {
			legalName: "Acme",
			countryCode: "NG" as const,
			taxId: "1234567890",
		},
		buyer: { legalName: "Client", countryCode: "NG" as const },
		sellerTaxStatus: "vat_registered" as const,
		taxTreatment: "exclusive_rate" as const,
		taxRate: 10,
	};

	it("reduces the VAT base for an invoice-level before-tax discount", () => {
		const result = calculateInvoiceCompliance({
			...base,
			lineItems: [{ quantity: 1, price: 100 }],
			discountMode: "invoice_before_tax",
			discount: 20,
		});

		expect(result.subtotal).toBe(100);
		expect(result.totalTax).toBe(8);
		expect(result.grandTotal).toBe(88);
	});

	it("subtracts an invoice-level after-tax discount from the total", () => {
		const result = calculateInvoiceCompliance({
			...base,
			lineItems: [{ quantity: 1, price: 100 }],
			discountMode: "invoice_after_tax",
			discount: 20,
		});

		expect(result.subtotal).toBe(100);
		expect(result.totalTax).toBe(10);
		expect(result.grandTotal).toBe(90);
	});

	it("reduces each line's base for line-level discounts", () => {
		const result = calculateInvoiceCompliance({
			...base,
			lineItems: [{ quantity: 1, price: 100, discount: 20 }],
			discountMode: "line",
		});

		expect(result.totalTax).toBe(8);
		expect(result.grandTotal).toBe(88);
	});

	it("defaults a stored discount with no mode to after-tax", () => {
		const result = calculateInvoiceCompliance({
			...base,
			lineItems: [{ quantity: 1, price: 100 }],
			discount: 20,
		});

		expect(result.totalTax).toBe(10);
		expect(result.grandTotal).toBe(90);
	});

	it("refuses to combine invoice-level and line-level discounts", () => {
		expect(() =>
			calculateInvoiceCompliance({
				...base,
				lineItems: [{ quantity: 1, price: 100, discount: 10 }],
				discountMode: "invoice_before_tax",
				discount: 20,
			}),
		).toThrow(/cannot be combined/i);
	});

	it("refuses a line discount larger than the line amount", () => {
		expect(() =>
			calculateInvoiceCompliance({
				...base,
				lineItems: [{ quantity: 1, price: 50, discount: 60 }],
				discountMode: "line",
			}),
		).toThrow(/cannot exceed/i);
	});

	it("refuses an invoice discount larger than the subtotal", () => {
		expect(() =>
			calculateInvoiceCompliance({
				...base,
				lineItems: [{ quantity: 1, price: 50 }],
				discountMode: "invoice_after_tax",
				discount: 60,
			}),
		).toThrow(/cannot exceed/i);
	});

	it("computes included VAT on the discounted base for inclusive prices", () => {
		const result = calculateInvoiceCompliance({
			...base,
			taxTreatment: "inclusive_rate",
			lineItems: [{ quantity: 1, price: 100 }],
			discountMode: "invoice_before_tax",
			discount: 20,
		});

		// 80 = base incl. tax; included tax = round(80 * 10 / 110) = 7.27.
		expect(result.totalTax).toBe(7.27);
		expect(result.grandTotal).toBe(80);
	});
});

describe("calculateInvoiceCompliance line VAT categories", () => {
	const base = {
		seller: { legalName: "Acme", countryCode: "NG" as const },
		buyer: { legalName: "Client", countryCode: "NG" as const },
		sellerTaxStatus: "vat_registered" as const,
		taxTreatment: "exclusive_rate" as const,
		taxRate: 7.5,
	};

	it("charges VAT only on standard-rated lines", () => {
		const result = calculateInvoiceCompliance({
			...base,
			lineItems: [
				{ quantity: 1, price: 100, vatCategory: "standard" },
				{ quantity: 1, price: 100, vatCategory: "exempt" },
			],
		});

		expect(result.subtotal).toBe(200);
		expect(result.totalTax).toBe(7.5);
		expect(result.grandTotal).toBe(207.5);
	});

	it("does not charge VAT when every line is exempt or zero-rated", () => {
		for (const vatCategory of ["exempt", "zero_rated"] as const) {
			const result = calculateInvoiceCompliance({
				...base,
				lineItems: [{ quantity: 1, price: 100, vatCategory }],
			});
			expect(result.totalTax).toBe(0);
			expect(result.grandTotal).toBe(100);
		}
	});

	it("derives included VAT from standard lines only", () => {
		const result = calculateInvoiceCompliance({
			...base,
			taxTreatment: "inclusive_rate",
			lineItems: [
				{ quantity: 1, price: 100, vatCategory: "standard" },
				{ quantity: 1, price: 100, vatCategory: "exempt" },
			],
		});

		// 100 = base incl. tax; included tax = round(100 * 7.5 / 107.5) = 6.98.
		expect(result.totalTax).toBe(6.98);
		expect(result.grandTotal).toBe(200);
	});

	it("bills a fractional quantity in full", () => {
		const result = calculateInvoiceCompliance({
			...base,
			lineItems: [{ quantity: 2.5, price: 1999.99 }],
		});

		expect(result.subtotal).toBe(4999.98);
		expect(result.totalTax).toBe(375);
		expect(result.grandTotal).toBe(5374.98);
	});

	it("keeps an all-standard invoice identical to the invoice-level rate", () => {
		const result = calculateInvoiceCompliance({
			...base,
			lineItems: [
				{ quantity: 2, price: 100, vatCategory: "standard" },
				{ quantity: 1, price: 50, vatCategory: "standard" },
			],
		});

		expect(result.subtotal).toBe(250);
		expect(result.totalTax).toBe(18.75);
		expect(result.grandTotal).toBe(268.75);
	});
});

describe("roundCurrency", () => {
	it("rounds positive and negative half-cent values", () => {
		expect(roundCurrency(1.005)).toBe(1.01);
		expect(roundCurrency(-1.005)).toBe(-1.01);
		expect(roundCurrency(Number.NaN)).toBe(0);
	});
});
