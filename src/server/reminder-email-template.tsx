import {
	Body,
	Button,
	Container,
	Head,
	Html,
	Link,
	Preview,
	Section,
	Text,
} from "@react-email/components";
import { render } from "@react-email/render";
import { Fragment } from "react";
import { formatInvoiceDate, formatMoney } from "#/features/invoices/format";
import {
	collectibleBalance,
	invoiceNetPayable,
	isCollectibleStatus,
} from "./data/invoice-balance";
import type { Invoice } from "./data/invoices";
import { FONT_BODY, FONT_NUM, T } from "./email-tokens";

/**
 * Customer-facing reminder email templates, authored as React Email components.
 *
 * The reminder ENGINE (scheduler sweep, queueing cadence, eligibility, retry
 * and the shared Resend quota) is unchanged. This module only renders the body
 * of the email the queued drain sends, so the redesign cannot move money,
 * change numbering, alter status transitions or introduce a second send.
 *
 * Four variants map to the queued `reminder_events.stage`, with a
 * partial-payment override because a balance reminder reads differently from a
 * first-time chase:
 *
 *   before_due                -> upcoming
 *   due_date                  -> due_today
 *   overdue_* / escalated     -> overdue
 *   any stage, part-paid      -> partial_payment
 *
 * Every amount comes from the ONE WS3 balance authority (`invoiceNetPayable` /
 * `collectibleBalance`), and the outstanding balance is never the original
 * total once a partial payment exists.
 *
 * Tooling parity: Midday (the canonical upstream) authors these emails with
 * `@react-email/components`; this port keeps that authoring model. It deviates
 * deliberately on content — Midday's `invoice-reminder.tsx` shows no amounts and
 * its `invoice-overdue.tsx` is a seller-side notice, both thinner than the
 * financial detail this product requires — and on rendering: `render(...,
 * { pretty: false })` avoids the Prettier pass so the Worker bundle stays lean.
 */

export type ReminderEmailVariant =
	| "upcoming"
	| "due_today"
	| "overdue"
	| "partial_payment";

export type ReminderEmailContact = {
	email?: string;
	phone?: string;
	address?: string;
	website?: string;
};

export type ReminderEmailInput = {
	variant: ReminderEmailVariant;
	invoiceNumber: string;
	customerName: string;
	businessName: string;
	currency: string;
	/** Net payable (WHT deducted) — the original invoice total. */
	total: number;
	/** Amount already received. */
	amountPaid: number;
	/** Authoritative outstanding balance; never the total after a partial payment. */
	balance: number;
	/** ISO date (`yyyy-mm-dd`) or an empty string. */
	dueDate: string;
	dateFormat: "iso" | "us" | "ng";
	/** Customer-facing status copy, already resolved. */
	statusLabel: string;
	/**
	 * The public invoice link, or an empty string when the invoice has no token
	 * (M2-2 mints the token at first delivery). An empty value omits the link
	 * and falls back to the payment instructions instead of rendering `/i/`.
	 */
	publicUrl: string;
	/** The seller's payment instructions, shown when there is no public link. */
	paymentDetails?: string;
	/** An optional direct payment URL, shown with the instructions. */
	paymentLink?: string;
	contact: ReminderEmailContact;
	signature?: string;
};

export type RenderedReminderEmail = {
	subject: string;
	preheader: string;
	html: string;
	text: string;
};

// Brand colours/type are shared with the billing emails (./email-tokens).

function asTrimmedString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * The variant for one queued event. A partial payment always wins, because the
 * remaining balance (not the original total) is the number that matters once
 * money has been received. Otherwise the captured stage decides.
 */
export function selectReminderVariant(input: {
	stage: string;
	amountPaid: number;
	balance: number;
}): ReminderEmailVariant {
	if (input.amountPaid > 0 && input.balance > 0) return "partial_payment";
	if (input.stage === "due_date") return "due_today";
	if (
		input.stage === "overdue_1" ||
		input.stage === "overdue_2" ||
		input.stage === "overdue_3" ||
		input.stage === "escalated"
	) {
		return "overdue";
	}
	return "upcoming";
}

/** Customer-facing status copy for the reminder body. */
export function reminderStatusLabel(status: string | undefined): string {
	switch (status) {
		case "overdue":
			return "Overdue";
		case "partially-paid":
			return "Partially paid";
		case "paid":
			return "Paid";
		case "canceled":
			return "Canceled";
		case "scheduled":
			return "Scheduled";
		case "draft":
			return "Draft";
		default:
			return "Awaiting payment";
	}
}

/**
 * Send gate shared by the drain: only an open (collectible) invoice may be
 * reminded. Paid, canceled, draft and scheduled documents are not payable, so
 * no reminder is ever sent for them — the "never send an overdue reminder for
 * an already paid or cancelled invoice" rule.
 */
export function isReminderSendable(invoice: { status?: string }): boolean {
	return isCollectibleStatus(invoice.status);
}

type SellerIdentity = ReminderEmailContact & {
	legalName?: string;
	tradingName?: string;
};

function sellerIdentity(invoice: Invoice): SellerIdentity {
	const compliance = invoice.compliance as { seller?: unknown } | undefined;
	const raw = compliance?.seller;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const seller = raw as Record<string, unknown>;
	return {
		legalName: asTrimmedString(seller.legalName),
		tradingName: asTrimmedString(seller.tradingName),
		email: asTrimmedString(seller.email),
		phone: asTrimmedString(seller.phone),
		address: asTrimmedString(seller.address),
		website: asTrimmedString(seller.website),
	};
}

/**
 * Project a mapped invoice + the queued event stage into render input. All
 * money comes from the WS3 authority; `businessName` is the seller's
 * customer-facing name, falling back to Invoicly only when the snapshot has
 * none.
 */
export function buildReminderEmailInput(
	invoice: Invoice,
	stage: string,
	options: { siteUrl?: string } = {},
): ReminderEmailInput {
	const balanceInput = {
		status: invoice.status,
		documentType: invoice.documentType,
		canceledAt: invoice.canceledAt,
		scheduledAt: invoice.scheduledAt,
		scheduleVersion: invoice.scheduleVersion,
		dueDate: invoice.dueDate,
		paymentAmount: invoice.paymentAmount,
		deliveredAt: invoice.deliveredAt,
		finalizedAt: invoice.finalizedAt,
		updatedAt: invoice.updatedAt,
		lifecycle: invoice.lifecycle as {
			sentAt?: number;
			emailDeliveredAt?: number;
		} | null,
		compliance: invoice.compliance,
		lineItems: invoice.lineItems,
	};
	const seller = sellerIdentity(invoice);
	const amountPaid = Math.max(0, invoice.paymentAmount);
	const balance = collectibleBalance(balanceInput);
	const siteUrl = (options.siteUrl ?? "").replace(/\/+$/, "");
	const token = invoice.token?.trim() ?? "";
	return {
		variant: selectReminderVariant({ stage, amountPaid, balance }),
		invoiceNumber: invoice.invoiceNumber,
		customerName: invoice.customerName,
		businessName: seller.legalName || seller.tradingName || "Invoicly",
		currency: invoice.currency,
		total: invoiceNetPayable(balanceInput),
		amountPaid,
		balance,
		dueDate: invoice.dueDate ?? "",
		dateFormat: invoice.dateFormat,
		statusLabel: reminderStatusLabel(invoice.status),
		// M2-2/H1: a token-less issued invoice has no live link. Never build
		// `/i/` from an empty token — omit the link and rely on the payment
		// instructions instead.
		publicUrl: token ? `${siteUrl}/i/${token}` : "",
		paymentDetails: invoice.paymentDetails?.trim() || undefined,
		paymentLink: invoice.paymentLink?.trim() || undefined,
		contact: {
			email: seller.email,
			phone: seller.phone,
			address: seller.address,
			website: seller.website,
		},
	};
}

function toneForVariant(variant: ReminderEmailVariant): {
	fill: string;
	tint: string;
} {
	switch (variant) {
		case "overdue":
			return { fill: T.danger, tint: T.dangerSoft };
		case "partial_payment":
			return { fill: T.warn, tint: T.warnSoft };
		default:
			return { fill: T.info, tint: T.infoSoft };
	}
}

function money(value: number, currency: string): string {
	return formatMoney(value, currency);
}

function dueDateLabel(input: ReminderEmailInput): string {
	return input.dueDate
		? formatInvoiceDate(input.dueDate, input.dateFormat)
		: "";
}

function subjectFor(input: ReminderEmailInput): string {
	const number = input.invoiceNumber;
	const outstanding = money(input.balance, input.currency);
	const due = dueDateLabel(input);
	switch (input.variant) {
		case "due_today":
			return `Invoice ${number} is due today`;
		case "overdue":
			return `Overdue invoice ${number} — ${outstanding} outstanding`;
		case "partial_payment":
			return `Balance reminder — ${outstanding} due on invoice ${number}`;
		default:
			return due
				? `Payment reminder — invoice ${number} due ${due}`
				: `Payment reminder — invoice ${number}`;
	}
}

function openingFor(input: ReminderEmailInput): string {
	const number = input.invoiceNumber;
	const outstanding = money(input.balance, input.currency);
	const due = dueDateLabel(input);
	switch (input.variant) {
		case "due_today":
			return `This is a reminder that invoice ${number} for ${outstanding} is due today.`;
		case "overdue":
			return due
				? `Our records show invoice ${number} for ${outstanding} is past its due date of ${due}.`
				: `Our records show invoice ${number} for ${outstanding} is past due.`;
		case "partial_payment":
			return `Thank you — we have received ${money(input.amountPaid, input.currency)} towards invoice ${number}. A remaining balance of ${outstanding} is outstanding.`;
		default:
			return due
				? `This is a friendly reminder that invoice ${number}, totalling ${money(input.total, input.currency)}, is due ${due}.`
				: `This is a friendly reminder that invoice ${number}, totalling ${money(input.total, input.currency)}, is due soon.`;
	}
}

function preheaderFor(input: ReminderEmailInput): string {
	const outstanding = money(input.balance, input.currency);
	const due = dueDateLabel(input);
	switch (input.variant) {
		case "due_today":
			return `Invoice ${input.invoiceNumber} is due today — ${outstanding} outstanding.`;
		case "overdue":
			return `Invoice ${input.invoiceNumber} is overdue — ${outstanding} outstanding.`;
		case "partial_payment":
			return `${outstanding} remains on invoice ${input.invoiceNumber}.`;
		default:
			return `Invoice ${input.invoiceNumber} is due${due ? ` ${due}` : ""} — ${outstanding} outstanding.`;
	}
}

type SummaryRow = { label: string; value: string; emphasis?: boolean };

function summaryRows(input: ReminderEmailInput): SummaryRow[] {
	const rows: SummaryRow[] = [
		{ label: "Invoice number", value: input.invoiceNumber },
		{ label: "Invoice total", value: money(input.total, input.currency) },
	];
	if (input.amountPaid > 0) {
		rows.push({
			label: "Amount paid",
			value: `− ${money(input.amountPaid, input.currency)}`,
		});
	}
	rows.push({
		label: "Amount due",
		value: money(input.balance, input.currency),
		emphasis: true,
	});
	if (dueDateLabel(input)) {
		rows.push({ label: "Due date", value: dueDateLabel(input) });
	}
	rows.push({ label: "Status", value: input.statusLabel });
	return rows;
}

function contactLines(contact: ReminderEmailContact): string[] {
	const lines: string[] = [];
	if (contact.email) lines.push(contact.email);
	if (contact.phone) lines.push(contact.phone);
	if (contact.address) lines.push(contact.address);
	if (contact.website) lines.push(contact.website);
	return lines;
}

// ---------------------------------------------------------------------------
// Inline styles (email clients ignore <style>; everything is inlined)
// ---------------------------------------------------------------------------

const bodyStyle = {
	backgroundColor: T.page,
	margin: "0",
	padding: "0",
	fontFamily: FONT_BODY,
	WebkitTextSizeAdjust: "100%" as const,
};

const containerStyle = {
	width: "100%",
	maxWidth: "600px",
	margin: "0 auto",
	backgroundColor: T.paper,
	border: `1px solid ${T.rule}`,
	borderRadius: "14px",
	overflow: "hidden",
};

const headerStyle = {
	padding: "20px 28px",
	borderBottom: `1px solid ${T.rule}`,
};

const wordmarkStyle = {
	margin: "0",
	fontSize: "15px",
	lineHeight: "1.4",
	fontWeight: "700",
	color: T.ink,
	letterSpacing: "0.02em",
};

const businessNameStyle = {
	margin: "2px 0 0",
	fontSize: "12px",
	lineHeight: "1.4",
	fontWeight: "500",
	color: T.ink3,
};

const pillStyle = {
	display: "inline-block",
	padding: "5px 12px",
	borderRadius: "999px",
	fontSize: "11px",
	lineHeight: "1.4",
	fontWeight: "600",
	letterSpacing: "0.04em",
	textTransform: "uppercase" as const,
};

const bodySectionStyle = { padding: "28px" };

const greetingStyle = {
	margin: "0",
	fontSize: "16px",
	lineHeight: "1.5",
	fontWeight: "600",
	color: T.ink,
};

const paragraphStyle = {
	margin: "12px 0 0",
	fontSize: "14px",
	lineHeight: "1.65",
	color: T.ink2,
};

const cardStyle = {
	margin: "22px 0 0",
	backgroundColor: T.paperSoft,
	border: `1px solid ${T.rule}`,
	borderRadius: "10px",
	padding: "6px 18px",
};

const labelCellStyle = {
	padding: "10px 0",
	borderBottom: `1px solid ${T.ruleSoft}`,
	fontFamily: FONT_BODY,
	fontSize: "13px",
	fontWeight: "600",
	lineHeight: "1.4",
	color: T.ink3,
	textAlign: "left" as const,
};

const valueCellStyle = {
	padding: "10px 0",
	borderBottom: `1px solid ${T.ruleSoft}`,
	fontFamily: FONT_NUM,
	fontSize: "14px",
	fontWeight: "600",
	lineHeight: "1.4",
	color: T.ink2,
	textAlign: "right" as const,
	whiteSpace: "nowrap" as const,
};

const labelEmphasisCellStyle = {
	...labelCellStyle,
	color: T.ink,
};

const valueEmphasisCellStyle = {
	...valueCellStyle,
	fontSize: "18px",
	fontWeight: "700",
	color: T.ink,
};

const ctaWrapStyle = { margin: "26px 0 0" };

const paymentHeadingStyle = {
	margin: "0",
	fontSize: "14px",
	lineHeight: "1.5",
	fontWeight: "600",
	color: T.ink,
};

const buttonStyle = {
	display: "inline-block",
	backgroundColor: T.accent,
	color: "#ffffff",
	fontFamily: FONT_BODY,
	fontSize: "15px",
	fontWeight: "600",
	lineHeight: "1",
	padding: "14px 30px",
	borderRadius: "8px",
	textDecoration: "none",
};

const fallbackStyle = {
	margin: "14px 0 0",
	fontSize: "12px",
	lineHeight: "1.6",
	color: T.ink3,
};

const linkStyle = {
	color: T.accent,
	wordBreak: "break-all" as const,
};

const footerStyle = {
	padding: "20px 28px",
	borderTop: `1px solid ${T.rule}`,
	backgroundColor: T.paperSoft,
};

const footerBusinessStyle = {
	margin: "0",
	fontSize: "13px",
	lineHeight: "1.5",
	fontWeight: "600",
	color: T.ink2,
};

const footerContactStyle = {
	margin: "4px 0 0",
	fontSize: "12px",
	lineHeight: "1.6",
	color: T.ink3,
};

const attributionStyle = {
	margin: "16px 0 0",
	fontSize: "11px",
	lineHeight: "1.6",
	color: T.ink3,
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

function ReminderEmail({ input }: { input: ReminderEmailInput }) {
	const tone = toneForVariant(input.variant);
	const rows = summaryRows(input);
	const contacts = contactLines(input.contact);
	return (
		<Html lang="en">
			<Head>
				<meta name="color-scheme" content="light only" />
				<meta name="supported-color-schemes" content="light only" />
			</Head>
			<Preview>{preheaderFor(input)}</Preview>
			<Body style={bodyStyle}>
				<Container style={containerStyle}>
					<Section style={headerStyle}>
						<table
							role="presentation"
							width="100%"
							cellPadding={0}
							cellSpacing={0}
							border={0}
						>
							<tbody>
								<tr>
									<td>
										<Text style={wordmarkStyle}>Invoicly</Text>
										<Text style={businessNameStyle}>{input.businessName}</Text>
									</td>
									<td align="right" valign="top">
										<span
											style={{
												...pillStyle,
												backgroundColor: tone.tint,
												color: tone.fill,
											}}
										>
											{input.statusLabel}
										</span>
									</td>
								</tr>
							</tbody>
						</table>
					</Section>

					<Section style={bodySectionStyle}>
						<Text style={greetingStyle}>Hello {input.customerName},</Text>
						<Text style={paragraphStyle}>{openingFor(input)}</Text>

						<Section style={cardStyle}>
							<table
								role="presentation"
								width="100%"
								cellPadding={0}
								cellSpacing={0}
								border={0}
							>
								<tbody>
									{rows.map((row) => (
										<tr key={row.label}>
											<td
												style={
													row.emphasis ? labelEmphasisCellStyle : labelCellStyle
												}
											>
												{row.label}
											</td>
											<td
												align="right"
												style={
													row.emphasis ? valueEmphasisCellStyle : valueCellStyle
												}
											>
												{row.value}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</Section>

						{input.publicUrl ? (
							<>
								<Section style={ctaWrapStyle}>
									<Button href={input.publicUrl} style={buttonStyle}>
										View invoice
									</Button>
								</Section>

								<Text style={fallbackStyle}>
									If the button does not work, copy this link into your browser:
									<br />
									<Link href={input.publicUrl} style={linkStyle}>
										{input.publicUrl}
									</Link>
								</Text>
							</>
						) : input.paymentDetails || input.paymentLink ? (
							<Section style={ctaWrapStyle}>
								<Text style={paymentHeadingStyle}>How to pay</Text>
								{input.paymentDetails ? (
									<Text style={paragraphStyle}>{input.paymentDetails}</Text>
								) : null}
								{input.paymentLink ? (
									<Text style={paragraphStyle}>
										Pay online:{" "}
										<Link href={input.paymentLink} style={linkStyle}>
											{input.paymentLink}
										</Link>
									</Text>
								) : null}
							</Section>
						) : null}
					</Section>

					<Section style={footerStyle}>
						<Text style={footerBusinessStyle}>{input.businessName}</Text>
						{contacts.length > 0 && (
							<Text style={footerContactStyle}>
								{contacts.map((line, index) => (
									<Fragment key={line}>
										{index > 0 && <br />}
										{line}
									</Fragment>
								))}
							</Text>
						)}
						{input.signature && (
							<Text style={footerContactStyle}>{input.signature}</Text>
						)}
						<Text style={attributionStyle}>
							This reminder was sent using Invoicly on behalf of{" "}
							{input.businessName}.
						</Text>
					</Section>
				</Container>
			</Body>
		</Html>
	);
}

function textBody(input: ReminderEmailInput): string {
	const lines: string[] = [];
	lines.push(`Hello ${input.customerName},`);
	lines.push("");
	lines.push(openingFor(input));
	lines.push("");
	for (const row of summaryRows(input)) {
		lines.push(`${row.label}: ${row.value}`);
	}
	lines.push("");
	if (input.publicUrl) {
		lines.push(`View invoice: ${input.publicUrl}`);
	} else {
		if (input.paymentDetails) {
			lines.push(`Payment details: ${input.paymentDetails}`);
		}
		if (input.paymentLink) {
			lines.push(`Pay online: ${input.paymentLink}`);
		}
	}
	lines.push("");
	lines.push(input.businessName);
	for (const line of contactLines(input.contact)) lines.push(line);
	if (input.signature) {
		lines.push("");
		lines.push(input.signature);
	}
	lines.push("");
	lines.push(
		`This reminder was sent using Invoicly on behalf of ${input.businessName}.`,
	);
	return lines.join("\n");
}

export async function renderReminderEmail(
	input: ReminderEmailInput,
): Promise<RenderedReminderEmail> {
	// `pretty: false` skips the Prettier formatting pass, keeping the Worker
	// bundle and per-send CPU lean. React escapes all interpolated text.
	const html = await render(<ReminderEmail input={input} />, { pretty: false });
	return {
		subject: subjectFor(input),
		preheader: preheaderFor(input),
		html,
		text: textBody(input),
	};
}
