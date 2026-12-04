import { DAY_MS, PLAN_PRICES_NGN } from "#/lib/entitlement";
import { bachsConfig, validateBachsCheckoutResponse } from "./bachs-invoices";

/**
 * Bachs plan checkout — the paid upgrade rail (account trial/entitlements WP-4).
 *
 * One-time, NGN-only, card or bank transfer. Bachs has no NGN recurring rail,
 * so this is a fixed-period purchase with renewal reminders, never an
 * auto-renewing subscription. Pricing is a raw amount at order time, so no
 * catalog product is needed:
 *   https://docs.bachs.io/guides/checkout/checkout-sessions#charge-a-raw-amount
 *
 * Fulfilment hangs off `checkout.completed`, the event that carries
 * `data.metadata` (the invoice path's `collection.succeeded` does not):
 *   https://docs.bachs.io/guides/webhooks/events/checkout-completed
 */

export type PlanPeriod = "monthly" | "annual";

/**
 * The single paid plan. Only monthly billing is offered (author, 2026-12-04):
 * the annual figures are **provisional** and the checkout route rejects an
 * annual period until the author confirms them. They stay here so a legacy
 * annual fulfilment can still be priced and parsed.
 */
export const PRO_PLAN = {
	id: "pro",
	name: "Invoicly Pro",
	/** NGN per month, paid monthly (author, 2026-12-04). */
	monthly: PLAN_PRICES_NGN.pro,
	/** Provisional annual total (20 % off twelve months); not offered. */
	annual: 134_400,
	/** Provisional annual price expressed per month (₦134,400 / 12). */
	annualMonthly: 11_200,
	/** Provisional annual saving versus paying monthly for a year. */
	savingPercent: 20,
} as const;

export const PLAN_PERIOD_DAYS: Record<PlanPeriod, number> = {
	monthly: 30,
	annual: 365,
};

/**
 * Allowance for wall-clock disagreement between the isolate that created the
 * checkout and the one that serves its webhook. `period_end` is fixed at
 * creation, so the "no longer than the period paid for" bound is evaluated as
 * `period_end - now`; if the webhook lands on an isolate whose clock is even a
 * few seconds behind the creator's, a legitimate one-period purchase exceeds
 * the bound and is rejected. Sandbox testing on one machine never shows this,
 * so the grace is explicit. It widens the anti-metadata-abuse bound by an hour,
 * which still cannot grant years.
 */
export const PLAN_PERIOD_GRACE_MS = 60 * 60 * 1000;

export function isPlanPeriod(value: unknown): value is PlanPeriod {
	return value === "monthly" || value === "annual";
}

/**
 * Owners that may receive Pro from a *sandbox* checkout.
 *
 * Sandbox money is not real, so on a public deployment a blanket sandbox grant
 * would hand out free Pro. Sandbox fulfilment therefore stays fail-closed by
 * default and is allowed only for the explicit test owner ids listed in
 * `BACHS_SANDBOX_PLAN_OWNERS` (comma-separated). Live payments are unaffected.
 */
export function isSandboxPlanGrantOwner(ownerId: string): boolean {
	const raw = process.env.BACHS_SANDBOX_PLAN_OWNERS ?? "";
	return raw
		.split(",")
		.map((value) => value.trim())
		.filter((value) => value.length > 0)
		.includes(ownerId);
}

/** The NGN amount in whole naira for a billing period. */
export function planAmount(period: PlanPeriod): number {
	return period === "annual" ? PRO_PLAN.annual : PRO_PLAN.monthly;
}

/** The UTC instant the paid period ends, as an ISO 8601 string. */
export function planPeriodEnd(period: PlanPeriod, now = Date.now()): string {
	return new Date(now + PLAN_PERIOD_DAYS[period] * DAY_MS).toISOString();
}

/**
 * Creates a hosted Bachs checkout for the plan and returns the redirect URL,
 * or null when no Bachs environment is configured (the caller maps null to a
 * 409/404). Mirrors `createBachsCheckout` in `bachs-invoices.ts`, including
 * the deliberate absence of the Connect `X-Account-Id` header: Bachs rejects
 * it when it names the platform's own organization, so the key alone
 * identifies the account.
 */
export async function createBachsPlanCheckout({
	ownerId,
	period,
}: {
	ownerId: string;
	period: PlanPeriod;
}): Promise<string | null> {
	const config = bachsConfig();
	if (!config) return null;
	const amount = planAmount(period);
	// `reference` must be unique per organization forever, including expired
	// checkouts (max 128 chars), so every attempt gets a fresh UUID. The owner
	// prefix is capped: Better Auth ids are short, but the reference has a hard
	// provider limit and the full id already travels in `metadata`.
	const reference = `plan-${ownerId.slice(0, 48)}-${period}-${crypto.randomUUID()}`;
	const returnUrl = `${config.origin}/settings?billing=return`;
	const response = await fetch(`${config.api}/v1/checkout-sessions`, {
		method: "POST",
		redirect: "manual",
		signal: AbortSignal.timeout(10_000),
		headers: {
			Authorization: `Bearer ${config.key}`,
			"Content-Type": "application/json",
			"Idempotency-Key": reference,
		},
		body: JSON.stringify({
			// Raw amount path: no product catalog, no product_cart.
			pricing: { currency: "NGN", amount: amount.toFixed(2) },
			payment_method_types: ["NGN_CARD", "NGN_BANK_TRANSFER"],
			reference,
			success_url: returnUrl,
			cancel_url: returnUrl,
			metadata: {
				kind: "plan",
				owner_id: ownerId,
				plan: PRO_PLAN.id,
				period,
				period_end: planPeriodEnd(period),
			},
		}),
	});
	if (!response.ok) throw new Error(`Bachs checkout HTTP ${response.status}`);
	const checkout = (await response.json()) as {
		checkout_id?: string;
		checkout_url?: string;
		expires_at?: string;
	};
	return validateBachsCheckoutResponse(checkout, config.checkout);
}

export type ParsedBachsPlanEvent = {
	ownerId: string;
	plan: "pro";
	period: PlanPeriod;
	paidUntil: string;
	checkoutId: string;
	amount: number;
};

/** Decimal string at NGN precision (2 dp), as Bachs sends money. */
const DECIMAL_2DP = /^\d{1,12}\.\d{2}$/;

/**
 * Parses a `checkout.completed` webhook that fulfils a plan purchase. Strict
 * by design: any missing or mismatched field returns null so a plan event can
 * never be settled as an invoice and an invoice event can never grant a plan.
 * Only `checkout.completed` carries `data.metadata`.
 */
export function parseBachsPlanEvent(
	event: unknown,
	now = Date.now(),
	expectedAccount?: string | null,
): ParsedBachsPlanEvent | null {
	if (!event || typeof event !== "object") return null;
	const { type, organization_id, account, data } = event as {
		type?: string;
		organization_id?: string;
		account?: string;
		data?: {
			checkout_id?: string;
			status?: string | null;
			mode?: string;
			payment_status?: string | null;
			metadata?: {
				kind?: string;
				owner_id?: string;
				plan?: string;
				period?: string;
				period_end?: string;
			};
			charge?: {
				id?: string;
				amount?: string;
				currency?: string;
				status?: string;
			};
		};
	};
	if (type !== "checkout.completed" || !data || typeof data !== "object")
		return null;

	// The plan checkout runs against this app's own Bachs organization, so a
	// signature-valid event for any other account is not ours to grant.
	if (expectedAccount) {
		const inputAccount =
			typeof account === "string" && account.startsWith("acct_")
				? account
				: typeof organization_id === "string" &&
						organization_id.startsWith("acct_")
					? organization_id
					: null;
		if (inputAccount !== expectedAccount) return null;
	}

	const metadata = data.metadata;
	if (!metadata || typeof metadata !== "object") return null;
	if (metadata.kind !== "plan") return null;
	if (typeof metadata.owner_id !== "string" || !metadata.owner_id.trim())
		return null;
	if (metadata.plan !== PRO_PLAN.id) return null;
	const period = metadata.period;
	if (!isPlanPeriod(period)) return null;
	if (typeof metadata.period_end !== "string") return null;
	const periodEnd = Date.parse(metadata.period_end);
	if (!Number.isFinite(periodEnd) || periodEnd <= now) return null;
	// `period_end` is computed at checkout creation and carried in metadata so a
	// webhook replay maps to the same instant. It must still be bounded by the
	// period that was actually paid for, otherwise metadata could grant years.
	if (
		periodEnd - now >
		PLAN_PERIOD_DAYS[period] * DAY_MS + PLAN_PERIOD_GRACE_MS
	)
		return null;

	if (
		data.status !== "completed" ||
		data.mode !== "payment" ||
		data.payment_status !== "paid"
	)
		return null;
	if (
		typeof data.checkout_id !== "string" ||
		!data.checkout_id.startsWith("chk_")
	)
		return null;
	const charge = data.charge;
	if (
		!charge ||
		typeof charge !== "object" ||
		charge.status !== "succeeded" ||
		charge.currency !== "NGN"
	)
		return null;
	const expected = planAmount(period).toFixed(2);
	if (
		typeof charge.amount !== "string" ||
		!DECIMAL_2DP.test(charge.amount) ||
		charge.amount !== expected
	)
		return null;

	return {
		ownerId: metadata.owner_id,
		plan: "pro",
		period,
		paidUntil: metadata.period_end,
		checkoutId: data.checkout_id,
		amount: Number(charge.amount),
	};
}
