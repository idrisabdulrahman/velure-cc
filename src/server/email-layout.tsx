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
import { FONT_BODY, FONT_NUM, T } from "./email-tokens";

/**
 * The one branded shell for every Invoicly transactional email.
 *
 * A message is described once as structured sections ({@link TransactionalEmailInput})
 * and this module derives BOTH the HTML and the plain-text body from it, so the
 * two can never disagree on a fact. It is the account/billing/notification
 * sibling of `reminder-email-template.tsx` (customer invoice reminders): same
 * header, card, CTA, footer and palette, so every email the product sends wears
 * one identity.
 *
 * Presentation only — it holds no money, status, scheduling or provider logic.
 * React escapes every interpolated value, and `pretty: false` keeps the Worker
 * bundle and per-send CPU lean.
 */

/** Header-pill tones; mirrors the reminder status colours. */
export type EmailTone = "ok" | "warn" | "danger" | "info" | "brand";

const TONES: Record<EmailTone, { fill: string; tint: string }> = {
	ok: { fill: T.ok, tint: T.okSoft },
	warn: { fill: T.warn, tint: T.warnSoft },
	danger: { fill: T.danger, tint: T.dangerSoft },
	info: { fill: T.info, tint: T.infoSoft },
	brand: { fill: T.accent, tint: "rgba(229,72,59,0.10)" },
};

export type EmailRow = { label: string; value: string; emphasis?: boolean };

export type EmailSection =
	| { kind: "paragraph"; text: string }
	| { kind: "rows"; title?: string; rows: EmailRow[] }
	/** Pre-joined lines such as "Amount: ₦1,000.00" — kept verbatim. */
	| { kind: "facts"; items: string[] }
	| { kind: "bullets"; items: string[] };

export type EmailFooter = {
	name: string;
	lines?: string[];
	/** Fine-print line explaining why the reader got the email. */
	note?: string;
};

export type TransactionalEmailInput = {
	/** Hidden preheader line shown in the inbox list. */
	preview: string;
	/** Header wordmark; defaults to "Invoicly". */
	wordmark?: string;
	/** Small line under the wordmark (business name, document type, ...). */
	subtitle?: string;
	badge?: { label: string; tone: EmailTone };
	/** Greeting line, for example "Hello Ada,". */
	opening?: string;
	heading: string;
	sections: EmailSection[];
	cta?: { label: string; url: string };
	/** Show the copy-the-link fallback under the CTA. Defaults to true. */
	linkFallback?: boolean;
	footer: EmailFooter;
};

/** Invoicly's own contact block, used by account and system mail. */
export const INVOICLY_FOOTER: EmailFooter = {
	name: "Invoicly",
	lines: ["support@invoicly.cv", "Ilorin, Kwara State", "invoicly.cv"],
};

export type RenderedEmail = { html: string; text: string };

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
};

const bodySectionStyle = { padding: "28px" };

const greetingStyle = {
	margin: "0",
	fontSize: "16px",
	lineHeight: "1.5",
	fontWeight: "600",
	color: T.ink,
};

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

const cardTitleStyle = {
	margin: "12px 0 2px",
	fontSize: "12px",
	lineHeight: "1.4",
	fontWeight: "600",
	letterSpacing: "0.04em",
	textTransform: "uppercase" as const,
	color: T.ink3,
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

const factLineStyle = {
	margin: "0",
	padding: "10px 0",
	borderBottom: `1px solid ${T.ruleSoft}`,
	fontFamily: FONT_NUM,
	fontSize: "14px",
	lineHeight: "1.5",
	color: T.ink2,
};

const bulletListStyle = {
	margin: "12px 0 0",
	paddingLeft: "20px",
	fontSize: "14px",
	lineHeight: "1.65",
	color: T.ink2,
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

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

function SectionBody({ section }: { section: EmailSection }) {
	switch (section.kind) {
		case "paragraph":
			return <Text style={paragraphStyle}>{section.text}</Text>;
		case "rows":
			return (
				<Section style={cardStyle}>
					{section.title && <Text style={cardTitleStyle}>{section.title}</Text>}
					<table
						role="presentation"
						width="100%"
						cellPadding={0}
						cellSpacing={0}
						border={0}
					>
						<tbody>
							{section.rows.map((row) => (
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
			);
		case "facts":
			return (
				<Section style={cardStyle}>
					{section.items.map((item, index) => (
						<Text
							key={item}
							style={
								index === section.items.length - 1
									? { ...factLineStyle, borderBottom: "none" }
									: factLineStyle
							}
						>
							{item}
						</Text>
					))}
				</Section>
			);
		case "bullets":
			return (
				<ul style={bulletListStyle}>
					{section.items.map((item) => (
						<li key={item}>{item}</li>
					))}
				</ul>
			);
	}
}

function TransactionalEmail({ input }: { input: TransactionalEmailInput }) {
	const tone = input.badge ? TONES[input.badge.tone] : null;
	const showFallback = Boolean(input.cta) && input.linkFallback !== false;
	const footerLines = input.footer.lines ?? [];
	return (
		<Html lang="en">
			<Head>
				<meta name="color-scheme" content="light only" />
				<meta name="supported-color-schemes" content="light only" />
			</Head>
			<Preview>{input.preview}</Preview>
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
										<Text style={wordmarkStyle}>
											{input.wordmark ?? "Invoicly"}
										</Text>
										{input.subtitle && (
											<Text style={subtitleStyle}>{input.subtitle}</Text>
										)}
									</td>
									{tone && input.badge && (
										<td align="right" valign="top">
											<span
												style={{
													...pillStyle,
													backgroundColor: tone.tint,
													color: tone.fill,
												}}
											>
												{input.badge.label}
											</span>
										</td>
									)}
								</tr>
							</tbody>
						</table>
					</Section>

					<Section style={bodySectionStyle}>
						{input.opening && (
							<Text style={greetingStyle}>{input.opening}</Text>
						)}
						<Text style={headingStyle}>{input.heading}</Text>
						{input.sections.map((section, index) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: sections are a static, ordered list from the caller.
							<SectionBody key={index} section={section} />
						))}
						{input.cta && (
							<>
								<Section style={ctaWrapStyle}>
									<Button href={input.cta.url} style={buttonStyle}>
										{input.cta.label}
									</Button>
								</Section>
								{showFallback && (
									<Text style={fallbackStyle}>
										If the button does not work, copy this link into your
										browser:
										<br />
										<Link href={input.cta.url} style={linkStyle}>
											{input.cta.url}
										</Link>
									</Text>
								)}
							</>
						)}
					</Section>

					<Section style={footerStyle}>
						<Text style={footerBusinessStyle}>{input.footer.name}</Text>
						{footerLines.length > 0 && (
							<Text style={footerContactStyle}>
								{footerLines.map((line, index) => (
									<Fragment key={line}>
										{index > 0 && <br />}
										{line}
									</Fragment>
								))}
							</Text>
						)}
						{input.footer.note && (
							<Text style={attributionStyle}>{input.footer.note}</Text>
						)}
					</Section>
				</Container>
			</Body>
		</Html>
	);
}

function emailText(input: TransactionalEmailInput): string {
	const lines: string[] = [];
	if (input.opening) lines.push(input.opening, "");
	lines.push(input.heading);
	for (const section of input.sections) {
		lines.push("");
		switch (section.kind) {
			case "paragraph":
				lines.push(section.text);
				break;
			case "rows":
				if (section.title) lines.push(section.title);
				for (const row of section.rows)
					lines.push(`${row.label}: ${row.value}`);
				break;
			case "facts":
				for (const item of section.items) lines.push(item);
				break;
			case "bullets":
				for (const item of section.items) lines.push(`- ${item}`);
				break;
		}
	}
	if (input.cta) lines.push("", `${input.cta.label}: ${input.cta.url}`);
	lines.push("", input.footer.name);
	for (const line of input.footer.lines ?? []) lines.push(line);
	if (input.footer.note) lines.push("", input.footer.note);
	return lines.join("\n");
}

export async function renderTransactionalEmail(
	input: TransactionalEmailInput,
): Promise<RenderedEmail> {
	const html = await render(<TransactionalEmail input={input} />, {
		pretty: false,
	});
	return { html, text: emailText(input) };
}
