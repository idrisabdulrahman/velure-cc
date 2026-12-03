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

/**
 * The warning sent once, a few days before a free trial's clock ends. It is the
 * only signal a trial owner gets before the wall, so it states the two facts
 * that matter: what still works, and that reminders + recurring drafts pause
 * when it ends. It never claims NRS compliance or a paid feature.
 */
export async function renderTrialEndingEmail(input: {
	daysPhrase: string;
	trialEndsOn?: string | null;
	usedInvoices?: number | null;
	cap: number;
	url: string;
}): Promise<RenderedEmail> {
	const rows: EmailRow[] = [];
	if (input.trialEndsOn) {
		rows.push({
			label: "Trial ends",
			value: input.trialEndsOn,
			emphasis: true,
		});
	}
	if (typeof input.usedInvoices === "number") {
		rows.push({
			label: "Trial invoices used",
			value: `${input.usedInvoices} of ${input.cap}`,
		});
	}
	const sections: EmailSection[] = [
		{
			kind: "paragraph",
			text: "You still have full access until then — create invoices, send reminders, and use every Invoicly feature.",
		},
	];
	if (rows.length > 0) {
		sections.push({ kind: "rows", rows });
	}
	sections.push(
		{
			kind: "paragraph",
			text: "When the trial ends, your workspace becomes read-only. Your data stays readable, exports keep working, and you can upgrade any time to start editing again.",
		},
		{
			kind: "paragraph",
			text: "Automatic invoice reminders and recurring draft invoices stay on while the trial is live, but pause if it ends without an upgrade.",
		},
	);
	return renderTransactionalEmail({
		preview: `Your Invoicly free trial ends ${input.daysPhrase}.`,
		badge: { label: "Trial ending", tone: "warn" },
		heading: `Your free trial ends ${input.daysPhrase}`,
		sections,
		cta: { label: "Upgrade to keep editing", url: input.url },
		footer: {
			...INVOICLY_FOOTER,
			note: "You received this because you have an Invoicly account on a free trial.",
		},
	});
}

/**
 * The notice sent once after a free trial's clock ends. It reassures on data
 * (readable, exportable, switchable) and names exactly what paused so the owner
 * is never left wondering why reminders and drafts stopped.
 */
export async function renderTrialLapsedEmail(input: {
	trialEndedOn?: string | null;
	trialEndsOn?: string | null;
	url: string;
}): Promise<RenderedEmail> {
	const ended = input.trialEndedOn ?? input.trialEndsOn ?? null;
	const sections: EmailSection[] = [
		{
			kind: "paragraph",
			text: `Your workspace is now read-only${ended ? ` (the trial ended ${ended})` : ""}. You can still sign in, read everything, export your data, and switch workspaces.`,
		},
		{
			kind: "paragraph",
			text: "Automatic invoice reminders and recurring draft invoices are paused. They resume as soon as you upgrade — anything you had queued is kept.",
		},
		{
			kind: "paragraph",
			text: "Upgrade any time to start editing again. Invoicly has no auto-renew, so nothing is charged unless you choose a plan.",
		},
	];
	return renderTransactionalEmail({
		preview: "Your Invoicly free trial has ended — your data is safe.",
		badge: { label: "Trial ended", tone: "warn" },
		heading: "Your free trial has ended",
		sections,
		cta: { label: "Upgrade to resume editing", url: input.url },
		footer: {
			...INVOICLY_FOOTER,
			note: "You received this because your Invoicly free trial ended.",
		},
	});
}
