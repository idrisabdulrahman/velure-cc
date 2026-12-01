import {
	type EmailRow,
	type EmailSection,
	INVOICLY_FOOTER,
	type RenderedEmail,
	renderTransactionalEmail,
} from "./email-layout";

/**
 * The account and notification emails, in the shared branded shell.
 *
 * Each builder describes its message as structured sections; `email-layout`
 * turns that into the HTML and the plain-text body together. Subjects, recipient
 * resolution, idempotency keys and the Resend call stay in the sender modules —
 * this file is copy and layout only.
 */

export async function renderWelcomeEmail(input: {
	name: string;
	url: string;
}): Promise<RenderedEmail> {
	return renderTransactionalEmail({
		preview: "Welcome to Invoicly — create your first invoice.",
		badge: { label: "Welcome", tone: "brand" },
		opening: `Hi ${input.name},`,
		heading: "Welcome to Invoicly",
		sections: [
			{
				kind: "paragraph",
				text: "Invoicly helps you create invoices, collect payments, and stay on top of Nigerian billing and compliance workflows.",
			},
			{
				kind: "bullets",
				items: [
					"Create and send a payment-ready invoice in minutes.",
					"Add your business details so every invoice is complete.",
					"Track what is unpaid, part-paid or overdue at a glance.",
				],
			},
		],
		cta: { label: "Create your first invoice", url: input.url },
		footer: {
			...INVOICLY_FOOTER,
			note: "You received this because you created an Invoicly account.",
		},
	});
}

export async function renderVerificationEmail(input: {
	name: string;
	url: string;
}): Promise<RenderedEmail> {
	return renderTransactionalEmail({
		preview: "Confirm your email address to finish setting up Invoicly.",
		badge: { label: "Verify", tone: "info" },
		opening: `Hi ${input.name},`,
		heading: "Verify your email",
		sections: [
			{
				kind: "paragraph",
				text: "Confirm your email address to finish setting up your Invoicly account.",
			},
			{
				kind: "paragraph",
				text: "This link expires in one hour. If you did not create an Invoicly account, you can ignore this email.",
			},
		],
		cta: { label: "Verify my email", url: input.url },
		footer: {
			...INVOICLY_FOOTER,
			note: "You received this because you signed up for Invoicly.",
		},
	});
}

export async function renderPasswordResetEmail(input: {
	name: string;
	url: string;
}): Promise<RenderedEmail> {
	return renderTransactionalEmail({
		preview: "Reset your Invoicly password — the link expires in one hour.",
		badge: { label: "Security", tone: "info" },
		opening: `Hi ${input.name},`,
		heading: "Reset your password",
		sections: [
			{
				kind: "paragraph",
				text: "We received a request to reset your Invoicly password.",
			},
			{
				kind: "paragraph",
				text: "This link expires in one hour. If you did not request a reset, you can ignore this email and your password will stay the same.",
			},
		],
		cta: { label: "Choose a new password", url: input.url },
		footer: {
			...INVOICLY_FOOTER,
			note: "You received this because a password reset was requested for your Invoicly account.",
		},
	});
}

export async function renderPaymentReceivedEmail(input: {
	customerName: string;
	invoiceNumber: string;
	amount: string;
	url: string;
	paidInFull: boolean;
}): Promise<RenderedEmail> {
	const sections: EmailSection[] = [
		{
			kind: "paragraph",
			text: `${input.customerName} paid ${input.amount} towards invoice ${input.invoiceNumber}.`,
		},
		{
			kind: "rows",
			rows: [
				{ label: "Invoice", value: input.invoiceNumber },
				{ label: "Customer", value: input.customerName },
				{ label: "Amount paid", value: input.amount, emphasis: true },
				{
					label: "Status",
					value: input.paidInFull ? "Paid in full" : "Partially paid",
				},
			],
		},
		{
			kind: "paragraph",
			text: input.paidInFull
				? "The invoice is now fully paid."
				: "The invoice is now partially paid.",
		},
	];
	return renderTransactionalEmail({
		preview: `${input.customerName} paid ${input.amount} towards invoice ${input.invoiceNumber}.`,
		badge: input.paidInFull
			? { label: "Paid in full", tone: "ok" }
			: { label: "Part-paid", tone: "warn" },
		heading: "Payment received",
		sections,
		cta: { label: "View invoices", url: input.url },
		footer: {
			...INVOICLY_FOOTER,
			note: "You received this because a payment was recorded against your invoice.",
		},
	});
}

export async function renderPaymentClaimedEmail(input: {
	customerName: string;
	invoiceNumber: string;
	amount: string;
	url: string;
}): Promise<RenderedEmail> {
	const sections: EmailSection[] = [
		{
			kind: "paragraph",
			text: `${input.customerName} says they paid ${input.amount} towards invoice ${input.invoiceNumber}.`,
		},
		{
			kind: "paragraph",
			text: "Open the invoice to confirm the payment before you mark it as paid.",
		},
		{
			kind: "rows",
			rows: [
				{ label: "Invoice", value: input.invoiceNumber },
				{ label: "Customer", value: input.customerName },
				{ label: "Amount claimed", value: input.amount, emphasis: true },
			],
		},
	];
	return renderTransactionalEmail({
		preview: `${input.customerName} says they paid invoice ${input.invoiceNumber}.`,
		badge: { label: "Action needed", tone: "warn" },
		heading: "Payment notice",
		sections,
		cta: { label: "Review invoices", url: input.url },
		footer: {
			...INVOICLY_FOOTER,
			note: "You received this because a customer marked your invoice as paid.",
		},
	});
}

export async function renderBillingRenewalEmail(input: {
	planName: string;
	daysPhrase: string;
	activeUntil?: string;
	url: string;
}): Promise<RenderedEmail> {
	const rows: EmailRow[] = [];
	if (input.activeUntil) {
		rows.push({
			label: "Access ends",
			value: input.activeUntil,
			emphasis: true,
		});
	}
	const sections: EmailSection[] = [
		{
			kind: "paragraph",
			text: `Your ${input.planName} access ends ${input.daysPhrase}. Invoicly does not auto-renew, so nothing is charged automatically.`,
		},
	];
	if (rows.length > 0) {
		sections.push({
			kind: "rows",
			rows: [{ label: "Plan", value: input.planName }, ...rows],
		});
	}
	sections.push({
		kind: "paragraph",
		text: "If you do nothing, your workspace becomes read-only, but your data stays readable and exports keep working.",
	});
	return renderTransactionalEmail({
		preview: `Your ${input.planName} access ends ${input.daysPhrase}. Nothing is charged automatically.`,
		badge: { label: "Renew soon", tone: "warn" },
		heading: `Your ${input.planName} access ends ${input.daysPhrase}`,
		sections,
		cta: { label: "Renew before your access lapses", url: input.url },
		footer: {
			...INVOICLY_FOOTER,
			note: "You received this because you hold an Invoicly plan.",
		},
	});
}
