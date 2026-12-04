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
import { FONT_BODY, FONT_NUM, T } from "./email-tokens";

/**
 * Branded transactional email for a one-time Invoicly plan purchase.
 *
 * This is the account/billing sibling of `reminder-email-template.tsx`: same
 * brand header, summary card, CTA + plain-text fallback and restrained footer,
 * so an owner meeting Invoicly through a reminder or through a purchase sees
 * one consistent identity. It renders only the message body — fulfilment,
 * idempotency and the Resend call stay in `plan-notifications.ts` — so a
 * template change can never move money or double-send.
 *
 * All money and dates arrive pre-formatted from `notifyPlanActivated`, keeping
 * the currency/date rules in the one place that already owns them. React
 * escapes every interpolated value.
 */

export type PlanActivatedEmailInput = {
	/** "Invoicly Pro" or "Invoicly Starter" for the purchased plan. */
	planLabel: string;
	period: "annual" | "monthly";
	/** Pre-formatted amount, for example "₦134,400.00". */
	amount: string;
	/** Pre-formatted end date, for example "1 December 2027". */
	activeUntil: string;
	/** Absolute URL to the plan/settings page. */
	manageUrl: string;
};

export type RenderedPlanEmail = {
	subject: string;
	preheader: string;
	html: string;
	text: string;
};

/** Invoicly's own contact block for account/billing mail. */
const CONTACT = {
	email: "support@invoicly.cv",
	address: "Ilorin, Kwara State",
	website: "invoicly.cv",
} as const;

function periodLabel(period: PlanActivatedEmailInput["period"]): string {
	return period === "annual" ? "Annual" : "Monthly";
}

function preheaderFor(input: PlanActivatedEmailInput): string {
	return `Your ${input.planLabel} plan is active until ${input.activeUntil}.`;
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

const subtitleStyle = {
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
	backgroundColor: T.okSoft,
	color: T.ok,
};

const bodySectionStyle = { padding: "28px" };

const headingStyle = {
	margin: "0",
	fontSize: "20px",
	lineHeight: "1.35",
	fontWeight: "700",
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

const labelEmphasisCellStyle = { ...labelCellStyle, color: T.ink };
const valueEmphasisCellStyle = {
	...valueCellStyle,
	fontSize: "18px",
	fontWeight: "700",
	color: T.ink,
};

const ctaWrapStyle = { margin: "26px 0 0" };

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

type DetailRow = { label: string; value: string; emphasis?: boolean };

function detailRows(input: PlanActivatedEmailInput): DetailRow[] {
	return [
		{ label: "Plan", value: input.planLabel },
		{ label: "Status", value: "Active" },
		{ label: "Billing period", value: periodLabel(input.period) },
		{ label: "Amount paid", value: input.amount },
		{ label: "Active until", value: input.activeUntil, emphasis: true },
	];
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

function PlanActivatedEmail({ input }: { input: PlanActivatedEmailInput }) {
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
										<Text style={subtitleStyle}>Billing</Text>
									</td>
									<td align="right" valign="top">
										<span style={pillStyle}>
											{input.planLabel.replace(/^Invoicly\s+/, "")}
										</span>
									</td>
								</tr>
							</tbody>
						</table>
					</Section>

					<Section style={bodySectionStyle}>
						<Text style={headingStyle}>{input.planLabel} is active</Text>
						<Text style={paragraphStyle}>
							Thanks for upgrading — your {input.planLabel} plan is active until{" "}
							{input.activeUntil}.
						</Text>

						<Section style={cardStyle}>
							<table
								role="presentation"
								width="100%"
								cellPadding={0}
								cellSpacing={0}
								border={0}
							>
								<tbody>
									{detailRows(input).map((row) => (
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

						<Text style={paragraphStyle}>
							Invoicly does not auto-renew, so nothing is charged again
							automatically. We will email you before your access lapses.
						</Text>

						<Section style={ctaWrapStyle}>
							<Button href={input.manageUrl} style={buttonStyle}>
								Manage your plan
							</Button>
						</Section>

						<Text style={fallbackStyle}>
							If the button does not work, copy this link into your browser:
							<br />
							<Link href={input.manageUrl} style={linkStyle}>
								{input.manageUrl}
							</Link>
						</Text>
					</Section>

					<Section style={footerStyle}>
						<Text style={footerBusinessStyle}>Invoicly</Text>
						<Text style={footerContactStyle}>
							{CONTACT.email}
							<br />
							{CONTACT.address}
							<br />
							{CONTACT.website}
						</Text>
						<Text style={attributionStyle}>
							You are receiving this because you upgraded to {input.planLabel}.
						</Text>
					</Section>
				</Container>
			</Body>
		</Html>
	);
}

function textBody(input: PlanActivatedEmailInput): string {
	const lines: string[] = [];
	lines.push(`${input.planLabel} is active`);
	lines.push("");
	lines.push(
		`Thanks for upgrading — your ${input.planLabel} plan is active until ${input.activeUntil}.`,
	);
	lines.push("");
	for (const row of detailRows(input)) lines.push(`${row.label}: ${row.value}`);
	lines.push("");
	lines.push(
		"Invoicly does not auto-renew, so nothing is charged again automatically. We will email you before your access lapses.",
	);
	lines.push("");
	lines.push(`Manage your plan: ${input.manageUrl}`);
	lines.push("");
	lines.push("Invoicly");
	lines.push(CONTACT.email);
	lines.push(CONTACT.address);
	lines.push(CONTACT.website);
	lines.push("");
	lines.push(
		`You are receiving this because you upgraded to ${input.planLabel}.`,
	);
	return lines.join("\n");
}

export async function renderPlanActivatedEmail(
	input: PlanActivatedEmailInput,
): Promise<RenderedPlanEmail> {
	// `pretty: false` keeps the Worker CPU/bundle lean, matching the reminder
	// renderer. React escapes every interpolated value.
	const html = await render(<PlanActivatedEmail input={input} />, {
		pretty: false,
	});
	return {
		subject: `${input.planLabel} is active`,
		preheader: preheaderFor(input),
		html,
		text: textBody(input),
	};
}
