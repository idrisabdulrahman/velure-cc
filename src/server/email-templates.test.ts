import { describe, expect, it } from "vitest";
import {
	renderBillingRenewalEmail,
	renderPasswordResetEmail,
	renderPaymentClaimedEmail,
	renderPaymentReceivedEmail,
	renderTrialEndingEmail,
	renderTrialLapsedEmail,
	renderVerificationEmail,
	renderWelcomeEmail,
} from "./account-emails";
import { renderInvoiceEmail } from "./invoice-email-template";

/**
 * Branded account/notification/invoice emails.
 *
 * These pin the presentation contract shared by every Invoicly transactional
 * email: the brand footer, the plain-text fallback matching the HTML, escaping
 * of interpolated values, and the facts each message must carry. No network and
 * no provider call — the renderers are pure.
 */

const CONTACT = ["support@invoicly.cv", "Ilorin, Kwara State"];

describe("branded account emails", () => {
	it("derives HTML and plain text from the same structure", async () => {
		const message = await renderWelcomeEmail({
			name: "Ada",
			url: "https://invoicly.cv/",
		});
		expect(message.html).toContain("https://invoicly.cv/");
		expect(message.text).toContain("https://invoicly.cv/");
		expect(message.html).toContain("Welcome to Invoicly");
		expect(message.text).toContain("Welcome to Invoicly");
	});

	it("always ships the Invoicly contact footer, not a Lagos office", async () => {
		for (const message of [
			await renderWelcomeEmail({ name: "Ada", url: "https://invoicly.cv/" }),
			await renderVerificationEmail({ name: "Ada", url: "https://x.test/v" }),
			await renderPasswordResetEmail({ name: "Ada", url: "https://x.test/r" }),
			await renderPaymentReceivedEmail({
				customerName: "Bola",
				invoiceNumber: "INV-1",
				amount: "NGN 1,000.00",
				url: "https://invoicly.cv/invoices",
				paidInFull: true,
			}),
			await renderPaymentClaimedEmail({
				customerName: "Bola",
				invoiceNumber: "INV-2",
				amount: "NGN 500.00",
				url: "https://invoicly.cv/invoices",
			}),
			await renderBillingRenewalEmail({
				planName: "Invoicly Pro",
				daysPhrase: "in 7 days",
				url: "https://invoicly.cv/settings",
			}),
			await renderTrialEndingEmail({
				daysPhrase: "in 3 days",
				trialEndsOn: "4 December 2026",
				usedInvoices: 4,
				cap: 10,
				url: "https://invoicly.cv/settings",
			}),
			await renderTrialLapsedEmail({
				trialEndedOn: "30 November 2026",
				url: "https://invoicly.cv/settings",
			}),
			await renderInvoiceEmail({
				documentLabel: "Invoice",
				documentName: "invoice",
				invoiceNumber: "INV-3",
				customerName: "Bola",
				publicUrl: "https://invoicly.cv/i/tok",
				facts: ["Amount: NGN 1,000.00"],
			}),
		]) {
			for (const line of CONTACT) {
				expect(message.html).toContain(line);
				expect(message.text).toContain(line);
			}
			expect(message.html).not.toContain("Lagos");
		}
	});

	it("escapes an interpolated display name in HTML", async () => {
		const message = await renderVerificationEmail({
			name: "<b>Ada</b>",
			url: "https://x.test/v",
		});
		expect(message.html).toContain("&lt;b&gt;Ada&lt;/b&gt;");
		expect(message.html).not.toContain("<b>Ada</b>");
	});

	it("states a full settlement as fully paid and a part payment as partial", async () => {
		const full = await renderPaymentReceivedEmail({
			customerName: "Ada Ltd",
			invoiceNumber: "INV-1",
			amount: "NGN 1,000.00",
			url: "https://invoicly.cv/invoices",
			paidInFull: true,
		});
		expect(full.text).toContain("Ada Ltd");
		expect(full.text).toContain("fully paid");
		expect(full.text).toContain("Paid in full");

		const part = await renderPaymentReceivedEmail({
			customerName: "Ada Ltd",
			invoiceNumber: "INV-1",
			amount: "NGN 400.00",
			url: "https://invoicly.cv/invoices",
			paidInFull: false,
		});
		expect(part.text).toContain("partially paid");
		expect(part.text).not.toContain("fully paid");
	});

	it("asks the seller to confirm a payment claim", async () => {
		const message = await renderPaymentClaimedEmail({
			customerName: "Bola",
			invoiceNumber: "INV-2",
			amount: "NGN 500.00",
			url: "https://invoicly.cv/invoices",
		});
		expect(message.text).toContain("confirm the payment");
		expect(message.html).toContain("Payment notice");
	});

	it("keeps the no-auto-renew promise in the renewal reminder", async () => {
		const message = await renderBillingRenewalEmail({
			planName: "Invoicly Pro",
			daysPhrase: "tomorrow",
			activeUntil: "2 December 2026",
			url: "https://invoicly.cv/settings",
		});
		expect(message.text).toContain("does not auto-renew");
		expect(message.text).toContain("https://invoicly.cv/settings");
		expect(message.text).toContain("2 December 2026");
	});

	it("warns a trial owner what pauses and how many invoices they have used", async () => {
		const message = await renderTrialEndingEmail({
			daysPhrase: "in 3 days",
			trialEndsOn: "4 December 2026",
			usedInvoices: 7,
			cap: 10,
			url: "https://invoicly.cv/settings",
		});
		expect(message.text).toContain("your workspace becomes read-only");
		expect(message.text).toContain("reminders");
		expect(message.text).toContain("recurring");
		expect(message.text).toContain("7 of 10");
		expect(message.html).toContain("7 of 10");
		expect(message.text).toContain("4 December 2026");
	});

	it("reassures a lapsed owner that data is safe and names what paused", async () => {
		const message = await renderTrialLapsedEmail({
			trialEndedOn: "30 November 2026",
			url: "https://invoicly.cv/settings",
		});
		expect(message.text).toContain("read-only");
		expect(message.text).toContain("export");
		expect(message.text).toContain(
			"Automatic invoice reminders and recurring draft invoices are paused",
		);
		expect(message.text).toContain("no auto-renew");
		expect(message.text).toContain("30 November 2026");
	});
});

describe("branded invoice email", () => {
	const input = {
		documentLabel: "Invoice",
		documentName: "invoice",
		invoiceNumber: "INV-2026-0002",
		customerName: "Acme Ltd",
		publicUrl: "https://invoicly.cv/i/public-token",
		facts: ["Amount: ₦155,000.00", "Due date: 1 February 2026", "PO: PO-7788"],
	};

	it("carries every fact in both the HTML and the text", async () => {
		const message = await renderInvoiceEmail(input);
		for (const fact of input.facts) {
			expect(message.text).toContain(fact);
			expect(message.html).toContain(fact);
		}
		expect(message.text).toContain("https://invoicly.cv/i/public-token");
		expect(message.html).toContain("https://invoicly.cv/i/public-token");
	});

	it("attributes the message to the seller when known", async () => {
		const message = await renderInvoiceEmail({
			...input,
			businessName: "Acme Studio Ltd",
		});
		expect(message.html).toContain("Acme Studio Ltd");
		expect(message.text).toContain("on behalf of Acme Studio Ltd");
	});

	it("falls back to Invoicly when the seller name is unknown", async () => {
		const message = await renderInvoiceEmail(input);
		expect(message.text).not.toContain("on behalf of");
		expect(message.text).toContain("sent using Invoicly");
	});
});
