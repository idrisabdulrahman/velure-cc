import {
	type EmailFooter,
	INVOICLY_FOOTER,
	type RenderedEmail,
	renderTransactionalEmail,
} from "./email-layout";

/**
 * The customer-facing invoice email (the PDF delivery).
 *
 * Shared by the on-demand "Send invoice" route and the scheduled dispatcher, so
 * both wear the same brand as the customer reminders. The PDF attachment, the
 * reply-to address and the provider call stay in the senders; this is the body
 * copy and layout only.
 */

export type InvoiceEmailInput = {
	/** Capitalised document label, e.g. "Invoice", "Pro-forma invoice". */
	documentLabel: string;
	/** Lower-case label used in prose, e.g. "invoice", "debit note". */
	documentName: string;
	invoiceNumber: string;
	customerName: string;
	/** Public, token-scoped invoice URL. */
	publicUrl: string;
	/** Pre-formatted lines such as "Amount: ₦155,000.00". */
	facts: string[];
	/** Seller name, when known, so the email is on their behalf. */
	businessName?: string | null;
};

export async function renderInvoiceEmail(
	input: InvoiceEmailInput,
): Promise<RenderedEmail> {
	const facts = input.facts.filter((line) => line.trim().length > 0);
	const seller = input.businessName?.trim();
	const footer: EmailFooter = {
		...INVOICLY_FOOTER,
		note: seller
			? `This email was sent using Invoicly on behalf of ${seller}.`
			: "This email was sent using Invoicly.",
	};
	const sections = [
		{
			kind: "paragraph" as const,
			text: `Your ${input.documentName} ${input.invoiceNumber} for ${input.customerName} is attached as a PDF.`,
		},
		...(facts.length > 0 ? [{ kind: "facts" as const, items: facts }] : []),
		{
			kind: "paragraph" as const,
			text: "You can also view it online at any time using the button below.",
		},
	];
	return renderTransactionalEmail({
		preview: `Your ${input.documentName} ${input.invoiceNumber} is attached.`,
		subtitle: seller ?? undefined,
		badge: { label: input.documentLabel, tone: "brand" },
		opening: "Hi,",
		heading: `${input.documentLabel} ${input.invoiceNumber}`,
		sections,
		cta: { label: `View ${input.documentName}`, url: input.publicUrl },
		footer,
	});
}
