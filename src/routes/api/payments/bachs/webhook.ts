import { createFileRoute } from "@tanstack/react-router";
import {
	bachsConfig,
	parseBachsEvent,
	verifyBachsWebhook,
} from "#/server/bachs-invoices";
import {
	isSandboxPlanGrantOwner,
	parseBachsPlanEvent,
} from "#/server/bachs-plans";
import { grantPaidEntitlement } from "#/server/data/entitlement-grants";
import {
	consumeFixedWindowRateLimit,
	getClientIp,
	readRequestText,
} from "#/server/http-security";
import { notifySellerPaymentSettled } from "#/server/payment-notifications";
import { notifyPlanActivated } from "#/server/plan-notifications";
import { getSupabaseAdminClient } from "#/server/supabase";

export async function handle({ request }: { request: Request }) {
	// Each Bachs environment signs with its own endpoint secret; a wrong secret
	// can never verify, so any mismatch fails closed below. A mixed
	// sandbox+live configuration fails closed too, matching bachsConfig().
	if (process.env.BACHS_WEBHOOK_SECRET && process.env.BACHS_LIVE_WEBHOOK_SECRET)
		return new Response(null, { status: 404 });
	const liveSecret = process.env.BACHS_LIVE_WEBHOOK_SECRET;
	const secret = process.env.BACHS_WEBHOOK_SECRET ?? liveSecret;
	if (!secret) return new Response(null, { status: 404 });
	let raw: string;
	try {
		raw = await readRequestText(request);
	} catch {
		return new Response(null, { status: 413 });
	}
	// HMAC over up to 256 KB is real CPU on the free plan; bound garbage
	// floods before verification. 429 is retryable, so a legitimate
	// delivery throttled here is redelivered by Bachs.
	const ip = getClientIp(request);
	if (
		ip &&
		!(await consumeFixedWindowRateLimit(
			getSupabaseAdminClient(),
			"webhook-ip",
			ip,
			60,
			60,
		))
	)
		return new Response(null, { status: 429 });
	if (
		!verifyBachsWebhook(
			raw,
			request.headers.get("x-bachs-signature-v2"),
			secret,
		)
	)
		return new Response(null, { status: 401 });
	let event: ReturnType<typeof JSON.parse>;
	try {
		event = JSON.parse(raw);
	} catch {
		return new Response(null, { status: 400 });
	}
	// Plan purchases are a different event shape (`checkout.completed` with
	// `data.metadata`); settle them before the invoice parser, which
	// deliberately ignores everything it does not recognise. A failed grant
	// answers 503 so Bachs redelivers; the RPC is idempotent.
	const config = bachsConfig();
	const plan = parseBachsPlanEvent(event, Date.now(), config?.account);
	if (plan) {
		// A sandbox checkout is not a real payment. On a public deployment a
		// blanket sandbox grant would hand out free Pro, so sandbox fulfilment
		// is fail-closed by default and only allowed for the explicit test
		// owners in `BACHS_SANDBOX_PLAN_OWNERS`. A live payment always grants.
		if (!liveSecret && !isSandboxPlanGrantOwner(plan.ownerId)) {
			console.warn(
				JSON.stringify({
					event: "bachs_plan_ignored_non_live",
					owner: plan.ownerId,
					checkout: plan.checkoutId,
					at: new Date().toISOString(),
				}),
			);
			return Response.json({ received: true, plan: false });
		}
		// A live grant is only ever ours if it is bound to this deployment's own
		// Bachs account. `bachsConfig()` supplies that account, but it returns
		// null when the live env set is incomplete — and then the parser's
		// account check is skipped. Without this guard, a deployment that sets
		// only `BACHS_LIVE_WEBHOOK_SECRET` would grant Pro for a signature-valid
		// event naming *any* account. Fail closed and make it retryable so the
		// misconfiguration is visible instead of silently crediting a stranger.
		if (!config?.account) {
			console.error(
				JSON.stringify({
					event: "bachs_plan_unbound_account",
					owner: plan.ownerId,
					checkout: plan.checkoutId,
					at: new Date().toISOString(),
				}),
			);
			return new Response(null, { status: 503 });
		}
		try {
			const entitlement = await grantPaidEntitlement({
				ownerId: plan.ownerId,
				plan: plan.plan,
				paidUntil: plan.paidUntil,
			});
			console.log(
				JSON.stringify({
					event: "bachs_plan_fulfilled",
					owner: plan.ownerId,
					plan: plan.plan,
					period: plan.period,
					checkout: plan.checkoutId,
					mode: liveSecret ? "live" : "sandbox",
					paidUntil: entitlement.paidUntil,
					at: new Date().toISOString(),
				}),
			);
			// The buyer hears from Bachs (its own receipt) but never from
			// Invoicly, so confirm the activation on our side too. Internal
			// accounts never expire and are not sold a plan, so they are
			// skipped. Best-effort: the call swallows its own failures.
			if (entitlement.status !== "internal" && entitlement.paidUntil) {
				await notifyPlanActivated({
					ownerId: plan.ownerId,
					checkoutId: plan.checkoutId,
					plan: plan.plan,
					period: plan.period,
					amount: plan.amount,
					paidUntil: entitlement.paidUntil,
				});
			}
			return Response.json({ received: true, plan: true });
		} catch (error) {
			console.error(
				"Bachs plan fulfilment failed",
				plan.checkoutId,
				error instanceof Error ? error.message : "database error",
			);
			return new Response(null, { status: 503 });
		}
	}
	// A plan-flagged event that failed the strict parser (stale `period_end`,
	// amount/currency mismatch, or a different account) must not disappear: the
	// invoice parser ignores plan metadata by design, so without this log a paid
	// checkout would be silently dropped with a 200. Acknowledge so Bachs stops
	// retrying, but leave an operator signal. `reference` is checked too, so a
	// plan purchase is still reported if Bachs ever omits `metadata`.
	const planReference =
		typeof event?.data?.reference === "string" &&
		event.data.reference.startsWith("plan-");
	if ((event?.data?.metadata?.kind === "plan" || planReference) && !plan) {
		console.warn(
			JSON.stringify({
				event: "bachs_plan_rejected",
				type: typeof event.type === "string" ? event.type : null,
				checkout:
					typeof event.data.checkout_id === "string"
						? event.data.checkout_id
						: null,
				reference: planReference ? event.data.reference : null,
				owner:
					typeof event.data.metadata?.owner_id === "string"
						? event.data.metadata.owner_id
						: null,
				at: new Date().toISOString(),
			}),
		);
		return Response.json({
			received: true,
			plan: false,
			reason: "unrecognised_plan_event",
		});
	}
	const parsed = parseBachsEvent(event);
	if (!parsed) return Response.json({ ignored: true });
	const client = getSupabaseAdminClient();

	if (parsed.kind === "lifecycle") {
		// Failed / expired / manual-review events are recorded for
		// reconciliation but never change the invoice balance and never block
		// a later success on the same reference.
		const { error } = await client.rpc("record_bachs_payment_outcome", {
			input_reference: parsed.input_reference,
			input_account: parsed.input_account,
			input_event_type: parsed.input_event_type,
			input_provider_status: parsed.input_provider_status,
			input_outcome: parsed.input_outcome,
			// The generated RPC args model an absent optional text as
			// `undefined`; the parser represents absence as `null`.
			input_reason: parsed.input_reason ?? undefined,
			input_provider_payment_id: parsed.input_provider_payment_id ?? undefined,
			input_raw_event: event,
		});
		if (error) return new Response(null, { status: 503 });
		return Response.json({ received: true, ignored: true });
	}

	const { kind: _kind, ...payment } = parsed;
	// The raw event is signature-verified at this point; store it so
	// reconciliation and disputes have the provider's own record.
	const { data, error } = await client.rpc("confirm_bachs_payment", {
		...payment,
		input_provider_payment_id: payment.input_provider_payment_id ?? undefined,
		input_raw_event: event,
	});
	if (error) return new Response(null, { status: 503 });
	if (typeof data === "object" && data && !Array.isArray(data)) {
		const result = data as {
			ok?: boolean;
			duplicate?: boolean;
			paid?: boolean;
			reason?: string;
		};
		if (!result.ok) {
			console.warn(
				"Bachs payment needs review",
				payment.input_reference,
				result.reason,
			);
		} else if (!result.duplicate) {
			// Automatic settlement: the invoice is already paid, so tell the
			// seller a buyer paid. Awaited because floating I/O is cancelled
			// when the Worker returns its response; the notifier swallows its
			// own failures, so a mail problem cannot turn a settled payment
			// into a retryable webhook error.
			await notifySellerPaymentSettled({
				reference: payment.input_reference,
				amount: payment.input_amount,
				currency: payment.input_currency,
				paidInFull: result.paid === true,
			});
		}
	}
	return Response.json({ received: true });
}

export const Route = createFileRoute("/api/payments/bachs/webhook")({
	server: { handlers: { POST: handle } },
});
