import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HtmlTemplate } from "#/lib/invoice-document/templates/html";
import { renderInvoicePdfDocument } from "#/server/pdf-layout";
import {
	getInvoiceTemplateSize,
	toInvoiceDocument,
} from "./invoice-document-adapter";
import type { InvoiceRecord } from "./types";

/**
 * L1 live-safe: with the flag off (the default) the mock-clearance artifacts
 * are dropped at the one place the HTML and PDF renderers read them, so no
 * rendered surface can carry the MOCK IRN/QR stamp. The flag-on branch is
 * pinned by `invoice-document-adapter.test.ts`.
 */

const mockClearedInvoice = {
	id: "invoice-a",
	token: "public-token",
	invoiceNumber: "INV-2026-1",
	customerName: "Buyer Ltd",
	currency: "NGN",
	type: "one-time",
	invoiceSize: "A4",
	dateFormat: "ng",
	paymentTermsDays: 14,
	template: "Default",
	issueDate: "2026-01-01",
	dueDate: "2026-01-15",
	status: "unpaid",
	total: 100,
	balance: 100,
	paymentAmount: 0,
	lineItems: [{ id: "line-a", name: "Service", quantity: 1, price: 100 }],
	createdAt: 1,
	updatedAt: 1,
	fiscalization: {
		status: "mock_cleared",
		provider: "mock",
		environment: "sandbox",
		mock: true,
		mockIrn: "MOCK-IRN-demo-1",
		qrCodePayload: "MOCK-SANDBOX|NOT-NRS-CLEARED|IRN=MOCK-IRN-demo-1",
	},
} as InvoiceRecord;

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("mock clearance artifacts are off by default", () => {
	it("drops mockClearance from the document the renderers consume", () => {
		expect(toInvoiceDocument(mockClearedInvoice).mockClearance).toBeUndefined();
	});

	it("renders no MOCK IRN/QR in the HTML template", () => {
		const invoiceDocument = toInvoiceDocument(mockClearedInvoice);
		const { width, height } = getInvoiceTemplateSize(invoiceDocument.template);
		const html = renderToStaticMarkup(
			<HtmlTemplate
				data={invoiceDocument}
				width={width}
				height={height}
				appearance="public"
			/>,
		);

		expect(html).not.toMatch(/MOCK/i);
		expect(html).not.toContain("NOT-NRS-CLEARED");
		// Positive control: the real content renders.
		expect(html).toContain("INV-2026-1");
	});

	it("emits no MOCK stamp bytes into the customer PDF", async () => {
		const bytes = await renderInvoicePdfDocument(
			toInvoiceDocument(mockClearedInvoice),
		);
		const content = Buffer.from(bytes).toString("latin1");
		expect(content).not.toContain("MOCK");
		expect(content).not.toContain("NOT-NRS-CLEARED");
	});

	it("keeps the flag-on branch intact", () => {
		vi.stubEnv("VITE_EINVOICING_ENABLED", "true");
		expect(toInvoiceDocument(mockClearedInvoice).mockClearance).toEqual({
			irn: "MOCK-IRN-demo-1",
			qrPayload: "MOCK-SANDBOX|NOT-NRS-CLEARED|IRN=MOCK-IRN-demo-1",
		});
	});
});
