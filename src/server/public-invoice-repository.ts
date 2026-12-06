import { getSessionCookie } from "better-auth/cookies";
import type { InvoiceRecord } from "#/features/invoices/types";
import { consumeFixedWindowRateLimit } from "#/server/http-security";
import { emitActivation } from "#/server/observability";
import { getSupabaseAdminClient } from "#/server/supabase";
import { getBachsPayableInvoice } from "./bachs-invoices";
import { recordInvoiceAudit } from "./data/audit";
import {
	convertQuoteToInvoice,
	mapInvoice,
	mapPublicInvoice,
	quoteAcceptanceIssue,
	rowToInvoiceDoc,
} from "./data/invoices";
import { insertPaymentClaim } from "./data/payment-claims";
import {
	getPublicPaymentContextForInvoice,
	invoiceByToken,
	listPublicInvoicePaymentsForInvoice,
	payableInvoiceIssue,
} from "./data/payments";
import { notifySellerPaymentClaimed } from "./payment-notifications";

export type Invoice = InvoiceRecord;

/**
 * Public invoice tokens are generated as `pub-<uuid>` (see
 * `data/invoices.ts`), so a real token is URL-safe. Any other value — a null
 * byte, a path separator, an empty string — is rejected here, before the RPC.
 * Without this, a malformed share link (`GET /api/invoice/public/%00`) makes
 * Postgres throw and the route answers a 500; with it, the route keeps its
 * "404 when not found" contract. The bound also caps the work one request can
 * force.
 */
const PUBLIC_INVOICE_TOKEN_PATTERN = /^[A-Za-z0-9._~-]{1,128}$/;

export function isWellFormedPublicInvoiceToken(token: string): boolean {
	return PUBLIC_INVOICE_TOKEN_PATTERN.test(token);
}

/**
 * PUB-07: the first-open signal is meant to mean "the buyer opened the link".
 * The public view endpoint is unauthenticated, so without a guard the seller
 * testing their own share link and a link-preview bot both stamp
 * `firstViewedAt` — the seller's dashboard then reads as if the customer had
 * seen the invoice.
 *
 * Two cheap, server-side gates keep it honest without an extra database call:
 *   - a request carrying a Better Auth session cookie is a signed-in app user,
 *     i.e. the seller reviewing their own invoice, not an anonymous buyer;
 *   - a known crawler / link-preview user agent is not a person reading the
 *     bill.
 * Both are read from headers already on the request (no subrequest, no CPU
 * beyond a regex), so the free-plan budget is untouched.
 */
const LINK_PREVIEW_OR_BOT_USER_AGENT =
	/bot\b|crawler|spider|crawl|slurp|bingpreview|facebookexternalhit|facebookcatalog|whatsapp|telegrambot|slack|discord|embedly|quora|pinterest|vkShare|W3C_Validator|headlesschrome|lighthouse|pingdom|uptime|statuscake|monitoring|preview|curl\/|wget|python-requests|python-urllib|axios\/|node-fetch|go-http-client|okhttp|java\//i;

export function shouldTrackPublicInvoiceView(request: Request): boolean {
	// A signed-in viewer is the seller (buyers are anonymous on this link).
	if (getSessionCookie(request)) return false;

	const userAgent = request.headers.get("user-agent")?.trim() ?? "";
	// No UA at all is a scripted fetch, not a browser.
	if (userAgent.length === 0) return false;
	return !LINK_PREVIEW_OR_BOT_USER_AGENT.test(userAgent);
}

async function getInvoiceByTokenWithClient(
	client: ReturnType<typeof getSupabaseAdminClient>,
	token: string,
) {
	// Defense in depth: every public entry point also checks, but this keeps
	// the invariant even if a future caller forgets.
	if (!isWellFormedPublicInvoiceToken(token)) return null;
	const { data, error } = await client.rpc("public_invoice_by_token", {
		input_token: token,
	});
	if (error) throw error;
	if (!data || typeof data !== "object" || Array.isArray(data)) return null;
	const raw = data as Record<string, unknown>;
	// Shape drift: hardened deployments wrap the row in
	// `{ countryCode, invoice }`, while older ones return the flat row.
	// Accept both so public links survive a pending migration.
	const nested = raw.invoice;
	const rpcRow =
		nested && typeof nested === "object" && !Array.isArray(nested)
			? (nested as Parameters<typeof rowToInvoiceDoc>[0])
			: (raw as Parameters<typeof rowToInvoiceDoc>[0]);
	if (!rpcRow || typeof rpcRow !== "object" || !("token" in rpcRow))
		return null;
	// `public_invoice_by_token` returns `{ countryCode, invoice }`, and that
	// `invoice` is the flat snake_case DB row; an older deployment returned the
	// row at the top level instead. Both shapes route through
	// `rowToInvoiceDoc`. The camelCase branch is a defensive fallback for an
	// already-doc-shaped payload — feeding a snake_case row through the camel
	// mapper yields an empty husk (every snake_case read is undefined).
	// Note: probe via a detached view so control-flow narrowing does not
	// collapse rpcRow (snake keys are required on InvoiceRow).
	const candidate = rpcRow as unknown as Record<string, unknown>;
	const isSnakeRow =
		typeof candidate.invoice_number === "string" ||
		Array.isArray(candidate.line_items);
	const doc = isSnakeRow
		? rowToInvoiceDoc({
				...rpcRow,
				token_revoked_at: null,
				customer_id: null,
				internal_notes: null,
				deleted_at: null,
				reminder: null,
				sync: null,
			})
		: {
				...candidate,
				tokenRevokedAt: undefined,
				customerId: undefined,
				internalNotes: undefined,
				deletedAt: undefined,
				reminder: undefined,
				sync: undefined,
			};
	const invoice = mapPublicInvoice(doc) as Invoice;
	return {
		invoice,
		countryCode: typeof raw.countryCode === "string" ? raw.countryCode : null,
	};
}

export async function getPublicInvoicePage(token: string) {
	if (!isWellFormedPublicInvoiceToken(token)) return null;
	const client = getSupabaseAdminClient();
	const result = await getInvoiceByTokenWithClient(client, token);
	if (!result) return null;
	const { invoice, countryCode } = result;

	const [paymentContext, paymentHistory, bachsInvoice] = await Promise.all([
		getPublicPaymentContextForInvoice(client, invoice, countryCode),
		listPublicInvoicePaymentsForInvoice(client, invoice.id),
		getBachsPayableInvoice(token),
	]);
	return {
		invoice,
		paymentContext,
		paymentHistory,
		bachsCheckoutAvailable: Boolean(bachsInvoice),
	};
}

export async function getInvoiceByToken(token: string) {
	if (!isWellFormedPublicInvoiceToken(token)) return null;
	return (
		(await getInvoiceByTokenWithClient(getSupabaseAdminClient(), token))
			?.invoice ?? null
	);
}

export async function recordPublicInvoiceView(
	token: string,
	request?: Request,
) {
	if (!isWellFormedPublicInvoiceToken(token)) {
		return { ok: false, alreadyTracked: false };
	}
	// PUB-07: only a real, anonymous browser open counts as the buyer's first
	// view. The seller's own signed-in open and a bot/link-preview fetch are
	// ignored so the dashboard signal stays truthful.
	if (request && !shouldTrackPublicInvoiceView(request)) {
		return { ok: true, alreadyTracked: false };
	}
	const client = getSupabaseAdminClient();
	const result = await getInvoiceByTokenWithClient(client, token);
	if (!result) return { ok: false, alreadyTracked: false };
	const lifecycle = result.invoice.lifecycle ?? {};
	const alreadyTracked = Boolean(lifecycle.firstViewedAt);
	if (!alreadyTracked) {
		const now = Date.now();
		const { data, error } = await client
			.from("invoices")
			.update({
				lifecycle: { ...lifecycle, firstViewedAt: now },
				updated_at: new Date(now).toISOString(),
			})
			.eq("id", result.invoice.id)
			// Read the workspace back in the same statement so the activation
			// log can name the tenant without an extra subrequest.
			.select("workspace_id")
			.maybeSingle();
		if (error) throw error;
		// WP-H: the first open of a public link is the "share opened" activation
		// signal. Emitted once (the `alreadyTracked` guard), with ids only — no
		// customer name, email or amount (`AGENTS.md` §8).
		emitActivation("invoice.share_opened", {
			invoiceId: result.invoice.id,
			workspaceId: (data as { workspace_id?: string } | null)?.workspace_id,
		});
	}
	return { ok: true, alreadyTracked };
}

export type PublicPaymentClaimResult =
	| { ok: true; duplicate: boolean }
	| {
			ok: false;
			reason: "not_found" | "rate_limited" | "amount_invalid" | "not_payable";
	  };

/**
 * Public "I've paid" submission (WP-A). Token-scoped and rate-limited. It
 * derives the workspace and invoice from the bearer token only — never from the
 * request body — and inserts an unverified claim; it never marks the invoice
 * Paid (only `recordPayment`, on seller confirmation, can do that).
 */
export async function submitPublicPaymentClaim(
	token: string,
	input: { amount: number; reference?: string; note?: string },
	options: { clientIp?: string | null } = {},
): Promise<PublicPaymentClaimResult> {
	const client = getSupabaseAdminClient();

	const tokenAllowed = await consumeFixedWindowRateLimit(
		client,
		"claim-token",
		token,
		5,
		600,
	);
	const ip = options.clientIp?.trim();
	const ipAllowed =
		tokenAllowed && ip
			? await consumeFixedWindowRateLimit(client, "claim-ip", ip, 20, 600)
			: true;
	if (!tokenAllowed || !ipAllowed) return { ok: false, reason: "rate_limited" };

	const row = await invoiceByToken(client, token);
	if (!row) return { ok: false, reason: "not_found" };
	const workspaceId =
		typeof row.workspace_id === "string" ? row.workspace_id : null;
	const invoiceId = typeof row.id === "string" ? row.id : null;
	if (!workspaceId || !invoiceId) return { ok: false, reason: "not_found" };

	const invoice = mapPublicInvoice(
		rowToInvoiceDoc({
			...row,
			token_revoked_at: null,
			customer_id: null,
			internal_notes: null,
			deleted_at: null,
			reminder: null,
			sync: null,
		} as unknown as Parameters<typeof rowToInvoiceDoc>[0]),
	) as Invoice;

	const notPayable = payableInvoiceIssue(invoice);
	if (notPayable) return { ok: false, reason: "not_payable" };
	if (
		!Number.isFinite(input.amount) ||
		input.amount <= 0 ||
		input.amount > invoice.balance
	)
		return { ok: false, reason: "amount_invalid" };

	const inserted = await insertPaymentClaim(client, {
		workspaceId,
		invoiceId,
		amount: input.amount,
		reference: input.reference,
		note: input.note,
	});
	// A buyer's first "I've paid" notice emails the seller so they can confirm
	// it without polling the app. Duplicates never re-notify; the notifier
	// swallows its own failures so a mail problem cannot fail the claim.
	if (!inserted.duplicate) {
		await notifySellerPaymentClaimed({
			workspaceId,
			invoiceNumber: invoice.invoiceNumber,
			customerName: invoice.customerName,
			amount: input.amount,
			currency: invoice.currency,
		});
	}
	emitActivation("payment.claim_submitted", {
		invoiceId,
		workspaceId,
		amount: input.amount,
		currency: invoice.currency,
		duplicate: inserted.duplicate,
	});
	return { ok: true, duplicate: inserted.duplicate };
}

export type PublicQuoteAcceptanceResult =
	| { ok: true; invoiceId: string; alreadyAccepted: boolean }
	| {
			ok: false;
			reason: "not_found" | "rate_limited" | "not_quote" | "not_open";
	  };

/**
 * Public "Accept quote" submission (WP-D). Token-scoped and rate-limited, like
 * `submitPublicPaymentClaim`. It derives the workspace and the quote from the
 * bearer token only — never from the request body — and asks
 * `convertQuoteToInvoice` to create exactly ONE payable invoice. The quote row
 * is never mutated into an invoice and is never deleted; a repeat accept
 * returns the existing invoice with `alreadyAccepted: true`.
 *
 * The shared `public_invoice_by_token` RPC is deliberately NOT used here: it
 * hides the private ids (owner, customer, internal notes) the conversion needs
 * and exposes only the public projection. This read keeps that projection out
 * of the response — the function returns an id and a status only.
 */
export async function submitPublicQuoteAcceptance(
	token: string,
	options: { clientIp?: string | null } = {},
): Promise<PublicQuoteAcceptanceResult> {
	const client = getSupabaseAdminClient();

	const tokenAllowed = await consumeFixedWindowRateLimit(
		client,
		"quote-accept-token",
		token,
		5,
		600,
	);
	const ip = options.clientIp?.trim();
	const ipAllowed =
		tokenAllowed && ip
			? await consumeFixedWindowRateLimit(
					client,
					"quote-accept-ip",
					ip,
					20,
					600,
				)
			: true;
	if (!tokenAllowed || !ipAllowed) return { ok: false, reason: "rate_limited" };

	// Token-scoped direct read: identity comes from the bearer token, never the
	// request body. The full row is needed to rebuild the mapped quote the
	// conversion carries forward.
	const { data: row, error } = await client
		.from("invoices")
		.select("*")
		.eq("token", token)
		.is("token_revoked_at", null)
		.maybeSingle();
	if (error) throw error;
	if (!row || row.deleted_at || row.canceled_at || row.status === "canceled") {
		return { ok: false, reason: "not_found" };
	}
	const workspaceId =
		typeof row.workspace_id === "string" ? row.workspace_id : null;
	if (!workspaceId) return { ok: false, reason: "not_found" };

	const quote = mapInvoice(rowToInvoiceDoc(row as never));
	const issue = quoteAcceptanceIssue(quote);
	if (issue === "not_quote") return { ok: false, reason: "not_quote" };
	if (issue === "already_accepted") {
		return {
			ok: true,
			invoiceId:
				quote.quoteConvertedInvoiceId ?? quote.convertedToInvoiceId ?? "",
			alreadyAccepted: true,
		};
	}
	if (issue === "not_open") return { ok: false, reason: "not_open" };

	const result = await convertQuoteToInvoice(client, workspaceId, quote, {
		actor: { type: "system", id: "public-accept" },
		ownerUserId: typeof row.user_id === "string" ? row.user_id : null,
		// The audit row is server-only; the workspace is the one resolved from
		// the token above, never an input.
		writer: (writeClient, userId, entry) =>
			recordInvoiceAudit(writeClient, userId, entry, { workspaceId }),
	});
	emitActivation("quote.accepted", {
		invoiceId: result.id,
		workspaceId,
		created: result.created,
	});
	return {
		ok: true,
		invoiceId: result.id,
		alreadyAccepted: !result.created,
	};
}
