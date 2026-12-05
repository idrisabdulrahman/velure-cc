import { describe, expect, it } from "vitest";
import { formatMoney } from "#/features/invoices/format";
import {
	buildReminderEmailInput,
	isReminderSendable,
	type ReminderEmailInput,
	renderReminderEmail,
	selectReminderVariant,
} from "./reminder-email-template";

/**
 * Reminder email rendering.
 *
 * These pin the presentation contract: four context-specific variants, the
 * authoritative outstanding balance (never the original total after a partial
 * payment), the public invoice CTA/URL, business contact details and a
 * plain-text fallback. No network, no database — the renderer is pure (aside
 * from React Email's synchronous-to-HTML render).
 */

function input(
	overrides: Partial<ReminderEmailInput> = {},
): ReminderEmailInput {
	return {
		variant: "upcoming",
		invoiceNumber: "INV-2026-0042",
		customerName: "Ada Obi",
		businessName: "Acme Studio Ltd",
		currency: "NGN",
		total: 100_000,
		amountPaid: 0,
		balance: 100_000,
		dueDate: "2026-12-05",
		dateFormat: "ng",
		statusLabel: "Awaiting payment",
		publicUrl: "https://invoicly.cv/i/pub-token",
		contact: {
			email: "billing@acme.test",
			phone: "+234 800 000 0000",
			address: "12 Marina, Lagos",
		},
		...overrides,
	};
}

function amountDueValue(html: string): string {
	const match = html.match(/Amount due<\/td>\s*<td[^>]*>([^<]+)<\/td>/);
	return match?.[1]?.trim() ?? "";
}

describe("renderReminderEmail — four variants", () => {
	it("renders the upcoming reminder with a due-date subject", async () => {
		const message = await renderReminderEmail(input({ variant: "upcoming" }));
		expect(message.subject).toContain("Payment reminder");
		expect(message.subject).toContain("INV-2026-0042");
		expect(message.subject).toContain("due");
		expect(message.text).toContain("friendly reminder");
		expect(message.html).toContain("friendly reminder");
	});

	it("renders the due-today reminder", async () => {
		const message = await renderReminderEmail(input({ variant: "due_today" }));
		expect(message.subject).toBe("Invoice INV-2026-0042 is due today");
		expect(message.text).toContain("is due today");
		expect(message.html).toContain("is due today");
	});

	it("renders the overdue reminder with the outstanding amount", async () => {
		const message = await renderReminderEmail(
			input({ variant: "overdue", statusLabel: "Overdue" }),
		);
		expect(message.subject).toContain("Overdue invoice INV-2026-0042");
		expect(message.subject).toContain(formatMoney(100_000, "NGN"));
		expect(message.text).toContain("past its due date");
		expect(message.html).toContain("Overdue");
	});

	it("renders the partial-payment balance reminder showing the remaining amount", async () => {
		const message = await renderReminderEmail(
			input({
				variant: "partial_payment",
				total: 100_000,
				amountPaid: 40_000,
				balance: 60_000,
				statusLabel: "Partially paid",
			}),
		);
		expect(message.subject).toContain("Balance reminder");
		expect(message.subject).toContain(formatMoney(60_000, "NGN"));
		// Amount paid and remaining balance both appear; the amount due row is
		// the remaining balance, NEVER the original total.
		expect(message.html).toContain("Amount paid");
		expect(amountDueValue(message.html)).toBe(formatMoney(60_000, "NGN"));
		expect(amountDueValue(message.html)).not.toBe(formatMoney(100_000, "NGN"));
		expect(message.text).toContain(
			`Amount paid: − ${formatMoney(40_000, "NGN")}`,
		);
		expect(message.text).toContain(`Amount due: ${formatMoney(60_000, "NGN")}`);
	});

	it("omits the amount-paid row for a first-time reminder", async () => {
		const message = await renderReminderEmail(input({ variant: "upcoming" }));
		expect(message.html).not.toContain("Amount paid");
		expect(amountDueValue(message.html)).toBe(formatMoney(100_000, "NGN"));
	});
});

describe("renderReminderEmail — shared layout contract", () => {
	it("shows invoice number, business name, customer, status and due date", async () => {
		const message = await renderReminderEmail(input({ variant: "upcoming" }));
		for (const expected of [
			"INV-2026-0042",
			"Acme Studio Ltd",
			"Ada Obi",
			"Awaiting payment",
		]) {
			expect(message.html).toContain(expected);
			expect(message.text).toContain(expected);
		}
		// Due date is rendered in the invoice's configured format.
		expect(message.html).toContain("Due date");
	});

	it("uses one prominent CTA link plus the plain-text URL fallback", async () => {
		const message = await renderReminderEmail(input({ variant: "upcoming" }));
		const url = "https://invoicly.cv/i/pub-token";
		expect(message.html).toContain(`href="${url}"`);
		expect(message.html).toContain("View invoice");
		expect(message.html).toContain(url);
		expect(message.text).toContain(`View invoice: ${url}`);
	});

	it("omits the link and falls back to payment instructions when there is no token (H1)", async () => {
		const message = await renderReminderEmail(
			input({ publicUrl: "", paymentDetails: "Zenith 1234567890" }),
		);
		// No broken `/i/` link and no "View invoice" CTA.
		expect(message.html).not.toContain("/i/");
		expect(message.text).not.toContain("/i/");
		expect(message.html).not.toContain("View invoice");
		// The payment instructions take its place.
		expect(message.html).toContain("How to pay");
		expect(message.html).toContain("Zenith 1234567890");
		expect(message.text).toContain("Payment details: Zenith 1234567890");
	});

	it("includes business contact information and restrained Invoicly attribution", async () => {
		const message = await renderReminderEmail(input({ variant: "upcoming" }));
		for (const detail of [
			"billing@acme.test",
			"+234 800 000 0000",
			"12 Marina, Lagos",
		]) {
			expect(message.html).toContain(detail);
			expect(message.text).toContain(detail);
		}
		expect(message.html).toContain("This reminder was sent using Invoicly");
		expect(message.text).toContain("This reminder was sent using Invoicly");
	});

	it("escapes user-supplied HTML in every field", async () => {
		const message = await renderReminderEmail(
			input({
				businessName: "<script>alert(1)</script>",
				customerName: "Ada <b>Obi</b>",
				invoiceNumber: "INV-&<>",
			}),
		);
		expect(message.html).not.toContain("<script>");
		expect(message.html).toContain("&lt;script&gt;");
		expect(message.html).toContain("Ada &lt;b&gt;Obi&lt;/b&gt;");
		expect(message.html).toContain("INV-&amp;&lt;&gt;");
	});

	it("supports currency formatting for non-NGN invoices", async () => {
		const message = await renderReminderEmail(
			input({ currency: "USD", total: 250, balance: 250 }),
		);
		expect(message.html).toContain(formatMoney(250, "USD"));
	});
});

describe("selectReminderVariant", () => {
	it("maps the queued stage to a variant", () => {
		expect(
			selectReminderVariant({
				stage: "before_due",
				amountPaid: 0,
				balance: 10,
			}),
		).toBe("upcoming");
		expect(
			selectReminderVariant({ stage: "due_date", amountPaid: 0, balance: 10 }),
		).toBe("due_today");
		for (const stage of ["overdue_1", "overdue_2", "overdue_3", "escalated"]) {
			expect(selectReminderVariant({ stage, amountPaid: 0, balance: 10 })).toBe(
				"overdue",
			);
		}
	});

	it("prefers the partial-payment variant once money has been received", () => {
		expect(
			selectReminderVariant({ stage: "due_date", amountPaid: 40, balance: 60 }),
		).toBe("partial_payment");
		expect(
			selectReminderVariant({
				stage: "overdue_1",
				amountPaid: 40,
				balance: 60,
			}),
		).toBe("partial_payment");
		// Fully paid (balance 0) is a closed invoice, not a balance reminder.
		expect(
			selectReminderVariant({
				stage: "overdue_1",
				amountPaid: 100,
				balance: 0,
			}),
		).toBe("overdue");
	});
});

describe("isReminderSendable", () => {
	it("only allows open invoices", () => {
		for (const status of ["unpaid", "partially-paid", "overdue"]) {
			expect(isReminderSendable({ status })).toBe(true);
		}
		for (const status of ["paid", "canceled", "draft", "scheduled"]) {
			expect(isReminderSendable({ status })).toBe(false);
		}
	});
});

describe("buildReminderEmailInput", () => {
	it("uses the WS3 net payable as the total and the collectible balance as outstanding", () => {
		const invoice = {
			id: "inv-a",
			token: "pub-token",
			documentType: "standard",
			invoiceNumber: "INV-1",
			customerName: "Ada Obi",
			currency: "NGN",
			dateFormat: "ng",
			dueDate: "2026-12-05",
			status: "partially-paid",
			paymentAmount: 40_000,
			deliveredAt: 1_760_000_000_000,
			finalizedAt: 1_760_000_000_000,
			updatedAt: 1_760_000_000_000,
			lineItems: [],
			compliance: {
				netPayable: 100_000,
				grandTotal: 110_000,
				withholdingTaxAmount: 10_000,
				seller: {
					legalName: "Acme Studio Ltd",
					email: "billing@acme.test",
				},
				buyer: { email: "ada@buyer.test" },
			},
		} as never;

		const built = buildReminderEmailInput(invoice, "overdue_1", {
			siteUrl: "https://invoicly.cv/",
		});

		expect(built.variant).toBe("partial_payment");
		expect(built.total).toBe(100_000);
		expect(built.amountPaid).toBe(40_000);
		expect(built.balance).toBe(60_000);
		expect(built.businessName).toBe("Acme Studio Ltd");
		expect(built.publicUrl).toBe("https://invoicly.cv/i/pub-token");
	});

	it("builds no public link for a token-less invoice and carries the payment instructions (H1)", () => {
		const invoice = {
			id: "inv-b",
			token: null,
			documentType: "standard",
			invoiceNumber: "INV-2",
			customerName: "Ada Obi",
			currency: "NGN",
			dateFormat: "ng",
			dueDate: "2026-12-05",
			status: "unpaid",
			paymentAmount: 0,
			deliveredAt: 1_760_000_000_000,
			finalizedAt: 1_760_000_000_000,
			updatedAt: 1_760_000_000_000,
			paymentDetails: "Zenith 1234567890",
			lineItems: [],
			compliance: { netPayable: 100_000, seller: { legalName: "Acme" } },
		} as never;

		const built = buildReminderEmailInput(invoice, "before_due", {
			siteUrl: "https://invoicly.cv",
		});

		expect(built.publicUrl).toBe("");
		expect(built.paymentDetails).toBe("Zenith 1234567890");
	});
});
