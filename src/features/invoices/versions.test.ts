import { describe, expect, it } from "vitest";
import type { InvoiceComplianceSnapshot } from "#/features/compliance/types";
import type { InvoiceRecord } from "./types";
import {
	applyInvoiceCorrection,
	evaluateInvoiceGraceDelete,
	GRACE_DELETE_CODE,
	INVOICE_GRACE_DELETE_WINDOW_MS,
	issuedAtForInvoice,
	publicInvoiceVersion,
	publicVersionLabel,
	snapshotInvoiceDocument,
} from "./versions";

const HOUR = 60 * 60 * 1000;

function compliance(
	overrides: Partial<InvoiceComplianceSnapshot> = {},
): InvoiceComplianceSnapshot {
	return {
		seller: { legalName: "Invoicly", countryCode: "NG" },
		buyer: { legalName: "Buyer", countryCode: "NG" },
		sellerTaxStatus: "vat_registered",
		placeOfSupply: "NG",
		taxRuleSetVersion: "ng-2026-q1",
		taxTreatment: "exclusive_rate",
		taxRate: 7.5,
		taxLabel: "VAT",
		taxLines: [],
		warnings: [],
		templateVariant: "vat_ready",
		subtotal: 100,
		totalTax: 7.5,
		withholding: {
			mode: "rule_based",
			category: "none",
			recipientEntityType: "corporate",
			recipientResidency: "resident",
			rate: 0,
			amount: 0,
			ruleVersion: "ng-2026-q1",
			manualOverride: false,
		},
		withholdingTaxPreset: "none",
		withholdingTaxLabel: "WHT",
		withholdingTaxRate: 0,
		withholdingTaxAmount: 0,
		netPayable: 107.5,
		grandTotal: 107.5,
		...overrides,
	};
}

function invoice(overrides: Partial<InvoiceRecord> = {}): InvoiceRecord {
	return {
		id: "invoice-1",
		token: "pub-1",
		documentType: "standard",
		invoiceNumber: "INV-2026-000001",
		customerId: "client-1",
		customerName: "Buyer",
		currency: "NGN",
		type: "one-time",
		invoiceSize: "A4",
		dateFormat: "ng",
		paymentTermsDays: 14,
		template: "Default",
		issueDate: "2026-01-01",
		dueDate: "2026-01-15",
		status: "unpaid",
		total: 107.5,
		balance: 107.5,
		paymentAmount: 0,
		lineItems: [{ id: "li-1", name: "Item", quantity: 1, price: 100 }],
		compliance: compliance(),
		createdAt: Date.parse("2026-01-01T00:00:00Z"),
		updatedAt: Date.parse("2026-01-01T00:00:00Z"),
		version: 1,
		...overrides,
	};
}

describe("grace delete window and decision", () => {
	it("owns exactly one 24-hour window constant", () => {
		expect(INVOICE_GRACE_DELETE_WINDOW_MS).toBe(24 * HOUR);
	});

	it("allows a draft or canceled invoice with no history", () => {
		for (const status of ["draft", "canceled"] as const) {
			const decision = evaluateInvoiceGraceDelete({
				issued: false,
				status,
				delivered: false,
				hasPayments: false,
				issuedAt: null,
				now: Date.parse("2026-01-10T00:00:00Z"),
			});
			expect(decision.allowed).toBe(true);
		}
	});

	it("refuses a non-issued invoice that carries payments", () => {
		const decision = evaluateInvoiceGraceDelete({
			issued: false,
			status: "draft",
			delivered: false,
			hasPayments: true,
			issuedAt: null,
			now: 0,
		});
		expect(decision.allowed).toBe(false);
		expect(decision.code).toBe(GRACE_DELETE_CODE.hasHistory);
	});

	it("allows a never-delivered issued invoice inside the window", () => {
		const now = Date.parse("2026-01-01T12:00:00Z");
		const decision = evaluateInvoiceGraceDelete({
			issued: true,
			status: "unpaid",
			delivered: false,
			hasPayments: false,
			issuedAt: now - 2 * HOUR,
			now,
		});
		expect(decision.allowed).toBe(true);
		expect(decision.code).toBe(GRACE_DELETE_CODE.allowed);
	});

	it("refuses a delivered issued invoice with a stable code", () => {
		const decision = evaluateInvoiceGraceDelete({
			issued: true,
			status: "unpaid",
			delivered: true,
			hasPayments: false,
			issuedAt: 0,
			now: 0,
		});
		expect(decision.allowed).toBe(false);
		expect(decision.code).toBe(GRACE_DELETE_CODE.delivered);
	});

	it("refuses an issued invoice with payments", () => {
		const decision = evaluateInvoiceGraceDelete({
			issued: true,
			status: "partially-paid",
			delivered: false,
			hasPayments: true,
			issuedAt: 0,
			now: 0,
		});
		expect(decision.allowed).toBe(false);
		expect(decision.code).toBe(GRACE_DELETE_CODE.hasPayments);
	});

	it("refuses an issued invoice outside the window", () => {
		const now = Date.parse("2026-01-03T00:00:00Z");
		const decision = evaluateInvoiceGraceDelete({
			issued: true,
			status: "unpaid",
			delivered: false,
			hasPayments: false,
			issuedAt: now - INVOICE_GRACE_DELETE_WINDOW_MS - 1,
			now,
		});
		expect(decision.allowed).toBe(false);
		expect(decision.code).toBe(GRACE_DELETE_CODE.windowExpired);
	});

	it("refuses when the issue time is unknown", () => {
		const decision = evaluateInvoiceGraceDelete({
			issued: true,
			status: "unpaid",
			delivered: false,
			hasPayments: false,
			issuedAt: null,
			now: 0,
		});
		expect(decision.allowed).toBe(false);
		expect(decision.code).toBe(GRACE_DELETE_CODE.windowUnknown);
	});
});

describe("issuedAtForInvoice", () => {
	it("prefers finalizedAt and falls back to createdAt", () => {
		expect(issuedAtForInvoice({ finalizedAt: 10, createdAt: 5 })).toBe(10);
		expect(issuedAtForInvoice({ createdAt: 5 })).toBe(5);
		expect(issuedAtForInvoice({})).toBeNull();
	});
});

describe("applyInvoiceCorrection", () => {
	it("never changes the number, currency, document type or customer link", () => {
		const current = invoice();
		// A wider literal: the extra keys must be ignored by the patch, proving
		// a correction cannot renumber or re-currency an invoice.
		const patch = {
			customerName: "New Buyer Name",
			dueDate: "2026-02-01",
			invoiceNumber: "INV-2099-000001",
			currency: "USD",
		};
		const next = applyInvoiceCorrection(current, patch);
		expect(next.invoiceNumber).toBe("INV-2026-000001");
		expect(next.currency).toBe("NGN");
		expect(next.documentType).toBe("standard");
		expect(next.customerId).toBe("client-1");
		expect(next.customerName).toBe("New Buyer Name");
		expect(next.dueDate).toBe("2026-02-01");
	});

	it("lets a correction blank the customer name", () => {
		const current = invoice();
		const next = applyInvoiceCorrection(current, { customerName: "   " });
		expect(next.customerName).toBe("");
	});

	it("keeps a notes-only change from touching the stored money", () => {
		const current = invoice();
		const next = applyInvoiceCorrection(current, { notes: "Corrected note" });
		expect(next.notes).toBe("Corrected note");
		expect(next.compliance).toBe(current.compliance);
		expect(next.total).toBe(current.total);
		expect(next.lineItems).toBe(current.lineItems);
	});

	it("recomputes money only from the STORED tax rate", () => {
		const current = invoice({
			compliance: compliance({ taxRate: 5, totalTax: 5, grandTotal: 105 }),
			total: 105,
		});
		const next = applyInvoiceCorrection(current, {
			lineItems: [{ id: "li-1", name: "Item", quantity: 2, price: 100 }],
		});
		// 200 subtotal at the STORED 5% rate — never today's 7.5%.
		expect(next.compliance?.taxRate).toBe(5);
		expect(next.compliance?.subtotal).toBe(200);
		expect(next.compliance?.totalTax).toBe(10);
		expect(next.compliance?.grandTotal).toBe(210);
	});
});

describe("snapshotInvoiceDocument", () => {
	it("returns a detached deep copy", () => {
		const current = invoice();
		const snapshot = snapshotInvoiceDocument(current);
		snapshot.lineItems[0].price = 999;
		expect(current.lineItems[0].price).toBe(100);
	});
});

describe("public version marker", () => {
	it("defaults to version 1 and exposes a corrected-at date", () => {
		expect(publicInvoiceVersion({}).version).toBe(1);
		expect(publicInvoiceVersion({ version: 3 }).version).toBe(3);
		expect(publicInvoiceVersion({ version: 0 }).version).toBe(1);
		expect(
			publicInvoiceVersion({ version: 2, correctedAt: 1234 }),
		).toMatchObject({ version: 2, correctedAt: 1234 });
		expect(publicVersionLabel({ version: 2 })).toBe("Version 2");
	});
});
