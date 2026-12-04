import { createFileRoute } from "@tanstack/react-router";
import { isPlanPeriod, isPurchasablePlan } from "#/lib/entitlement";
import { bachsConfig } from "#/server/bachs-invoices";
import { createBachsPlanCheckout } from "#/server/bachs-plans";
import { getMyEntitlement } from "#/server/data/entitlements";
import {
	consumeFixedWindowRateLimit,
	readRequestText,
} from "#/server/http-security";
import { getInvoiceUserContext } from "#/server/invoice-repository";
import { getSupabaseAdminClient } from "#/server/supabase";

/**
 * POST /api/billing/checkout — start the one-time NGN plan upgrade.
 *
 * Identity is the verified Better Auth session (`getInvoiceUserContext` mints
 * the RLS client); nothing in the body is trusted for ownership. The route
 * deliberately does NOT require a writable entitlement: an expired, read-only
 * account is exactly who must be able to pay, so the gate is authentication, a
 * JSON body, a per-user rate limit, and the existence of an owner entitlement
 * row. A member who owns no workspace has no row to credit, so they are
 * refused rather than charged.
 *
 * Both purchasable tiers (Starter, Pro) are sold monthly and annually. The
 * body carries the `(plan, period)` pair; the amount comes only from the
 * server-side catalog, so a client can never name a price.
 */
export async function handleBillingCheckout({ request }: { request: Request }) {
	const context = await getInvoiceUserContext(request);
	if (!context)
		return Response.json(
			{ error: "Authentication required." },
			{ status: 401 },
		);

	const contentType = request.headers.get("content-type") ?? "";
	if (!contentType.toLowerCase().includes("application/json"))
		return Response.json(
			{ error: "Expected a JSON request." },
			{ status: 415 },
		);

	let plan: unknown;
	let period: unknown;
	try {
		const body = JSON.parse(await readRequestText(request));
		plan = body?.plan;
		period = body?.period;
	} catch {
		return Response.json({ error: "Invalid request." }, { status: 400 });
	}
	if (!isPurchasablePlan(plan))
		return Response.json(
			{ error: "Choose a plan: Starter or Pro." },
			{ status: 400 },
		);
	if (!isPlanPeriod(period))
		return Response.json(
			{ error: "Choose monthly or annual billing." },
			{ status: 400 },
		);

	try {
		if (
			!(await consumeFixedWindowRateLimit(
				getSupabaseAdminClient(),
				"billing-checkout",
				context.userId,
				10,
				600,
			))
		)
			return Response.json(
				{ error: "Too many checkout attempts. Try again later." },
				{ status: 429 },
			);

		if (!bachsConfig())
			return Response.json(
				{ error: "Billing is not available yet." },
				{ status: 409 },
			);

		// An expired row is fine (that is who upgrades); a missing row means
		// this account owns no workspace, so there is nothing to credit.
		const entitlement = await getMyEntitlement(context.client, context.userId);
		if (!entitlement)
			return Response.json(
				{ error: "Create a workspace before upgrading." },
				{ status: 409 },
			);

		const url = await createBachsPlanCheckout({
			ownerId: context.userId,
			plan,
			period,
		});
		if (!url)
			return Response.json(
				{ error: "Billing is not available yet." },
				{ status: 409 },
			);
		return Response.json({ url }, { headers: { "Cache-Control": "no-store" } });
	} catch (error) {
		console.error(
			"Billing checkout failed",
			error instanceof Error ? error.message : "error",
		);
		return Response.json(
			{ error: "Could not open checkout. Try again later." },
			{ status: 503 },
		);
	}
}

/** Route-handler alias used by the file-route convention. */
export const handle = handleBillingCheckout;

export const Route = createFileRoute("/api/billing/checkout")({
	server: { handlers: { POST: handleBillingCheckout } },
});
