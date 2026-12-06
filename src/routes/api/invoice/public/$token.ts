import { createFileRoute } from "@tanstack/react-router";
import {
	consumeTokenAndIpRateLimit,
	getClientIp,
} from "#/server/http-security";
import { withRequestObservability } from "#/server/observability";
import {
	getPublicInvoicePage,
	recordPublicInvoiceView,
} from "#/server/public-invoice-repository";
import { getSupabaseAdminClient } from "#/server/supabase";

/**
 * Security M-1: the public page and its view-stamp are unauthenticated, so a
 * distributed fixed-window limit bounds token enumeration and stamp flooding.
 * Per share token and per client IP; both tiers are DB-backed (`AGENTS.md` §8).
 */
const PUBLIC_PAGE_TOKEN_LIMIT = 60;
const PUBLIC_PAGE_IP_LIMIT = 240;
const PUBLIC_PAGE_WINDOW_SECONDS = 60;

async function allowPublicPageRequest(
	request: Request,
	token: string,
): Promise<boolean> {
	return consumeTokenAndIpRateLimit(
		getSupabaseAdminClient(),
		"invoice-public-page",
		token,
		getClientIp(request),
		{
			tokenLimit: PUBLIC_PAGE_TOKEN_LIMIT,
			ipLimit: PUBLIC_PAGE_IP_LIMIT,
			windowSeconds: PUBLIC_PAGE_WINDOW_SECONDS,
		},
	);
}

function rateLimitedResponse() {
	return Response.json(
		{ error: "Too many requests. Try again shortly." },
		{
			status: 429,
			headers: { "Retry-After": String(PUBLIC_PAGE_WINDOW_SECONDS) },
		},
	);
}

// Both handlers run through `withRequestObservability` (WP-H): a failure yields
// one correlated server-error log line and a generic 500, never a stack trace or
// SQL in the body (`AGENTS.md` §8).
export const get = withRequestObservability(
	async (
		_requestId: string,
		{ request, params }: { request: Request; params: { token: string } },
	) => {
		if (!(await allowPublicPageRequest(request, params.token))) {
			return rateLimitedResponse();
		}
		const result = await getPublicInvoicePage(params.token);
		return result
			? Response.json(result, { headers: { "Cache-Control": "no-store" } })
			: Response.json({ error: "Invoice not found." }, { status: 404 });
	},
);

export const post = withRequestObservability(
	async (
		_requestId: string,
		{ request, params }: { request: Request; params: { token: string } },
	) => {
		if (!(await allowPublicPageRequest(request, params.token))) {
			return rateLimitedResponse();
		}
		const result = await recordPublicInvoiceView(params.token, request);
		return Response.json(result, { status: result.ok ? 200 : 404 });
	},
);

export const handlers = { GET: get, POST: post };

export const Route = createFileRoute("/api/invoice/public/$token")({
	server: { handlers },
});
