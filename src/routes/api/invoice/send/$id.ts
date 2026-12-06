import { createHash } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { Resend } from "resend";
import {
	CUSTOMER_REQUIRED_TO_LEAVE_DRAFT_MESSAGE,
	INVOICE_LINE_CLASSIFICATION_REQUIRED_MESSAGE,
} from "#/features/invoices/customer-gate";
import { formatInvoiceDate, formatMoney } from "#/features/invoices/format";
import { InvoiceTokenMintError } from "#/lib/invoice-token-error";
import {
	assertSendCustomerGate,
	mintInvoiceToken,
} from "#/server/data/invoices";
import { resolveActiveWorkspaceId } from "#/server/data/workspaces";
import {
	CapabilityRequiredError,
	requireDeliveryCapability,
	serverScopedClient,
} from "#/server/delivery-gate";
import {
	resolveSellerDisplayName,
	resolveSellerReplyTo,
} from "#/server/email-reply-to";
import { getServerEnv } from "#/server/env";
import {
	consumeUserAndWorkspaceRateLimit,
	safeErrorDetails,
} from "#/server/http-security";
import { renderInvoiceEmail } from "#/server/invoice-email-template";
import {
	getAuthenticatedInvoiceById,
	getInvoiceUserContext,
	type InvoiceUserContext,
	recordInvoiceDeliveryEvent,
} from "#/server/invoice-repository";
import { emitActivation } from "#/server/observability";
import { renderInvoicePdf } from "#/server/pdf";

function isValidEmail(value: string) {
	return /^\S+@\S+\.\S+$/.test(value);
}

function sanitizeFromAddress(value: string | undefined) {
	if (!value) return "Invoicly <onboarding@resend.dev>";
	return value;
}

function resendTagValue(value: string) {
	const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 256);
	return cleaned || "unknown";
}

/**
 * Security M-1: a distributed fixed-window send limit, per user and per
 * workspace. Generous enough for a real sending session; the point is to bound
 * a retry loop or a compromised session's outbound mail, not to throttle normal
 * use. DB-backed, not an isolate-local map (`AGENTS.md` §8).
 */
const SEND_USER_LIMIT = 20;
const SEND_WORKSPACE_LIMIT = 60;
const SEND_WINDOW_SECONDS = 600;

function invoiceEmailIdempotencyKey(input: {
	invoiceId: string;
	recipient: string;
	issuedAt: number;
}) {
	const hash = createHash("sha256")
		.update(`${input.invoiceId}:${input.recipient}:${input.issuedAt}`)
		.digest("hex");
	return `invoice-email-${hash}`;
}

async function recordDeliveryFailure(
	context: InvoiceUserContext,
	input: {
		invoiceId: string;
		recipient: string;
		error: string;
		publicUrl?: string;
	},
) {
	await recordInvoiceDeliveryEvent(context, {
		invoiceId: input.invoiceId,
		recipient: input.recipient,
		status: "failed",
		error: input.error,
		publicUrl: input.publicUrl,
	}).catch(() => null);
}

function errorMessage(error: unknown, fallback: string) {
	return error instanceof Error ? error.message : fallback;
}

function isProviderTimeout(error: unknown) {
	const message = errorMessage(error, "").toLowerCase();
	const cause = error instanceof Error ? error.cause : undefined;
	const causeCode =
		typeof cause === "object" && cause && "code" in cause
			? String((cause as { code?: unknown }).code)
			: "";

	return (
		message.includes("fetch failed") ||
		message.includes("timed out") ||
		causeCode === "ETIMEDOUT" ||
		causeCode === "EAI_AGAIN" ||
		causeCode === "ECONNRESET"
	);
}

export function providerErrorMessage(error: unknown) {
	if (isProviderTimeout(error)) {
		return "Email provider timed out. The invoice was not confirmed as sent; retry in a moment or use the share/download options.";
	}

	return "Email could not be sent. Retry or use the share/download options.";
}

async function withProviderTimeout<T>(promise: Promise<T>, timeoutMs: number) {
	let timeoutId: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timeoutId = setTimeout(() => {
			reject(new Error("Email provider timed out."));
		}, timeoutMs);
	});

	try {
		return await Promise.race([promise, timeout]);
	} finally {
		if (timeoutId) clearTimeout(timeoutId);
	}
}

async function sendInvoiceEmail({
	params,
	request,
}: {
	params: { id: string };
	request: Request;
}) {
	const resendApiKey = getServerEnv("RESEND_API_KEY");
	if (!resendApiKey) {
		return Response.json(
			{ ok: false, error: "Email delivery is temporarily unavailable." },
			{ status: 503 },
		);
	}

	const context = await getInvoiceUserContext(request);
	if (!context) {
		return Response.json(
			{ ok: false, error: "Authentication required." },
			{ status: 401 },
		);
	}

	const invoice = await getAuthenticatedInvoiceById(params.id, context);
	if (!invoice) {
		return Response.json(
			{ ok: false, error: "Invoice not found." },
			{ status: 404 },
		);
	}

	// M2: resolve the session's workspace (never the body) and require the
	// workspace OWNER's `delivery` capability before anything else. This runs
	// after the invoice load, so a non-member still gets a 404 rather than an
	// existence leak, and before the B2 gate, the PDF render and the provider
	// call. A Free/trial/lapsed account is refused here.
	const workspaceId = await resolveActiveWorkspaceId(
		context.client,
		context.userId,
	);
	if (!workspaceId) {
		return Response.json(
			{ ok: false, error: "No active workspace." },
			{ status: 403 },
		);
	}
	try {
		await requireDeliveryCapability({
			client: context.client,
			userId: context.userId,
			workspaceId,
			resource: "invoice_send",
		});
	} catch (error) {
		if (error instanceof CapabilityRequiredError) {
			return Response.json(
				{ ok: false, code: error.code, error: error.reason },
				{ status: 403 },
			);
		}
		throw error;
	}

	let payload: { to?: string };
	try {
		payload = await request.json();
	} catch {
		return Response.json(
			{ ok: false, error: "Invalid request body." },
			{ status: 400 },
		);
	}

	const to = payload.to?.trim().toLowerCase();
	if (!to || !isValidEmail(to)) {
		return Response.json(
			{ ok: false, error: "A valid recipient email is required." },
			{ status: 400 },
		);
	}

	// Security M-1: bound the provider-backed operation server-side, before the
	// customer gate, the PDF render and the provider call. Per user and per
	// workspace; the limiter reads the workspace owner's entitlement through the
	// server-scoped client (the RPC is service-role only).
	const limiterAllowed = await consumeUserAndWorkspaceRateLimit(
		serverScopedClient(context.client),
		"invoice-send",
		context.userId,
		workspaceId,
		{
			userLimit: SEND_USER_LIMIT,
			workspaceLimit: SEND_WORKSPACE_LIMIT,
			windowSeconds: SEND_WINDOW_SECONDS,
		},
	);
	if (!limiterAllowed) {
		return Response.json(
			{
				ok: false,
				code: "INVOICE_SEND_RATE_LIMITED",
				error: "Too many send attempts. Try again shortly.",
			},
			{ status: 429, headers: { "Retry-After": String(SEND_WINDOW_SECONDS) } },
		);
	}

	// B2 — customer required to leave Draft: a `sent` delivery event derives a
	// Draft invoice out of Draft (delivered_at → unpaid/overdue), so a
	// customer-less draft is rejected HERE, before the PDF render, the provider
	// call and any delivery-event write. Only the gate's own rejections are
	// mapped; anything else still bubbles to the route's 500 handler.
	try {
		await assertSendCustomerGate(context.client, context.userId, invoice);
	} catch (error) {
		const gateMessage = errorMessage(error, "");
		if (
			gateMessage === CUSTOMER_REQUIRED_TO_LEAVE_DRAFT_MESSAGE ||
			gateMessage === INVOICE_LINE_CLASSIFICATION_REQUIRED_MESSAGE ||
			gateMessage === "Customer not found."
		) {
			return Response.json({ ok: false, error: gateMessage }, { status: 400 });
		}
		throw error;
	}

	// M2-2: the public token is minted at first delivery, not at creation. An
	// invoice that already has a live one keeps it byte-for-byte; a token-less
	// invoice — or one whose token was revoked (it would be a dead link) — mints
	// now. An issued token-less row (an off-app send recorded while the account
	// was Free) mints through the sanctioned RPC after an upgrade — it is never
	// a silent dead-end.
	if (!invoice.token || invoice.tokenRevokedAt) {
		let minted: string | null;
		try {
			minted = await mintInvoiceToken(context.client, workspaceId, invoice.id);
		} catch (error) {
			if (error instanceof InvoiceTokenMintError) {
				const status = error.code === "CAPABILITY_REQUIRED" ? 403 : 500;
				return Response.json(
					{ ok: false, code: error.code, error: error.message },
					{ status },
				);
			}
			throw error;
		}
		if (!minted) {
			return Response.json(
				{
					ok: false,
					code: "TOKEN_MINT_UNAVAILABLE",
					error: "Could not prepare the invoice link.",
				},
				{ status: 409 },
			);
		}
		invoice.token = minted;
	}

	const publicUrl = `${new URL(request.url).origin}/i/${invoice.token}`;
	const isProforma = invoice.documentType === "proforma";
	const mailLabel =
		invoice.documentType === "credit_note"
			? "credit note"
			: invoice.documentType === "debit_note"
				? "debit note"
				: isProforma
					? "pro-forma invoice"
					: "invoice";
	const documentLabel = mailLabel.replace(/^./, (letter) =>
		letter.toUpperCase(),
	);

	// Issue #3 finding 3: let the buyer identify the amount, due date and their
	// PO from the email alone, without opening the attachment.
	const emailFacts: string[] = [
		`Amount: ${formatMoney(invoice.total, invoice.currency)}`,
	];
	if (invoice.dueDate) {
		emailFacts.push(
			`Due date: ${formatInvoiceDate(invoice.dueDate, invoice.dateFormat)}`,
		);
	}
	if (invoice.customerPoNumber?.trim()) {
		emailFacts.push(`PO: ${invoice.customerPoNumber.trim()}`);
	}

	let pdfBytes: Uint8Array;
	try {
		pdfBytes = await renderInvoicePdf(invoice);
	} catch (error) {
		console.error("Invoice PDF rendering failed", safeErrorDetails(error));
		const message = "Could not prepare the invoice attachment.";
		await recordDeliveryFailure(context, {
			invoiceId: invoice.id,
			recipient: to,
			error: message,
			publicUrl,
		});
		return Response.json({ ok: false, error: message }, { status: 500 });
	}

	const resend = new Resend(resendApiKey);
	// M-1: key on an immutable identity, never `updatedAt` — the token mint and
	// the `sent` event both bump `updated_at`, so keying on it would re-key a
	// retry and allow a second delivery. `finalizedAt ?? createdAt` never moves.
	const idempotencyKey = invoiceEmailIdempotencyKey({
		invoiceId: invoice.id,
		recipient: to,
		issuedAt: invoice.finalizedAt ?? invoice.createdAt,
	});
	const invoiceMessage = await renderInvoiceEmail({
		documentLabel,
		documentName: mailLabel,
		invoiceNumber: invoice.invoiceNumber,
		customerName: invoice.customerName,
		publicUrl,
		facts: emailFacts,
		businessName: resolveSellerDisplayName(invoice),
	});

	const result = await withProviderTimeout(
		resend.emails.send(
			{
				from: sanitizeFromAddress(getServerEnv("RESEND_FROM_EMAIL")),
				to,
				// EML-08: a reply reaches the seller whose invoice this is.
				replyTo: resolveSellerReplyTo(invoice),
				subject: `${documentLabel} ${invoice.invoiceNumber}`,
				text: invoiceMessage.text,
				html: invoiceMessage.html,
				attachments: [
					{
						filename: `${invoice.invoiceNumber}.pdf`,
						content: Buffer.from(pdfBytes),
						contentType: "application/pdf",
					},
				],
				tags: [
					{ name: "source", value: "invoice_share" },
					{ name: "invoice_id", value: resendTagValue(invoice.id) },
					{
						name: "invoice_number",
						value: resendTagValue(invoice.invoiceNumber),
					},
				],
			},
			{ idempotencyKey },
		),
		15_000,
	).catch((error: unknown) => ({
		data: null,
		error: error instanceof Error ? error : new Error("Failed to send email."),
	}));

	if (result.error) {
		const message = providerErrorMessage(result.error);
		console.error(
			"Invoice email provider failed",
			safeErrorDetails(result.error),
		);
		await recordDeliveryFailure(context, {
			invoiceId: invoice.id,
			recipient: to,
			error: message,
			publicUrl,
		});
		return Response.json(
			{
				ok: false,
				error: message,
			},
			{ status: isProviderTimeout(result.error) ? 503 : 502 },
		);
	}

	await recordInvoiceDeliveryEvent(context, {
		invoiceId: invoice.id,
		recipient: to,
		status: "sent",
		providerMessageId: result.data?.id ?? undefined,
		publicUrl,
	}).catch((error: unknown) => {
		// The email is already delivered at this point. Failing the request
		// here would make the client retry and re-send, so the route stays
		// idempotent: log loudly (delivery event + invoice send audit row may
		// be missing) and still answer 200. Resend also received a
		// deterministic idempotency key above, so even a genuine client retry
		// does not deliver twice.
		console.error(
			"Invoice email sent but the delivery/audit record failed; reconcile invoice_audit_log for this invoice",
			safeErrorDetails(error),
		);
	});

	// WP-H: one activation line when an invoice is issued (sent to the buyer).
	// Actor + resource ids only; the recipient address stays out of the log
	// (`AGENTS.md` §8).
	emitActivation("invoice.issued", {
		invoiceId: invoice.id,
		actorUserId: context.userId,
		documentType: invoice.documentType,
	});

	return Response.json({
		ok: true,
		id: result.data?.id ?? null,
		// M2-2: the token minted at first delivery, so the success screen can
		// reveal the working public link without a second round trip.
		token: invoice.token,
	});
}

export async function handle({
	params,
	request,
}: {
	params: { id: string };
	request: Request;
}) {
	try {
		return await sendInvoiceEmail({ params, request });
	} catch (error) {
		console.error("Invoice email send failed", safeErrorDetails(error));
		return Response.json(
			{
				ok: false,
				error: "Failed to send invoice email.",
			},
			{ status: 500 },
		);
	}
}

export const Route = createFileRoute("/api/invoice/send/$id")({
	server: {
		handlers: {
			POST: handle,
		},
	},
});
