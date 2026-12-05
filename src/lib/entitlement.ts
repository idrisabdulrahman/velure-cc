/**
 * Account entitlement contracts — pure, framework-free.
 *
 * One free trial clock per **owner account** (`owner_id`), not per workspace.
 * The database (`public.account_entitlements` + the write guard) is the
 * enforcement boundary; these helpers only translate a row into the state the
 * UI renders. Keep them dependency-free so the same rules are unit-testable
 * without a Supabase client.
 */

export const TRIAL_DAYS = 14;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const TRIAL_MS = TRIAL_DAYS * DAY_MS;

/**
 * Standard invoices a trial account may issue before it becomes read-only.
 * Mirrors `app.trial_invoice_cap()` in
 * `20261201000000_trial_invoice_cap.sql`; the SQL is the enforcement, this is
 * the number the UI explains. Keep the two in step.
 */
export const TRIAL_INVOICE_CAP = 10;

export type EntitlementStatus = "trial" | "active" | "expired" | "internal";

/**
 * The modelled account plans. `internal` is an operator/CI account, never a
 * purchasable tier. The database constrains `account_entitlements.plan` to
 * null plus the purchasable values (`free`, `starter`, `pro`); `internal` is
 * carried by `status`, not by a plan string.
 */
export const PLAN_IDS = ["free", "starter", "pro", "internal"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

/**
 * Premium capabilities. Delivery, wider team roles and the CRM pipeline are
 * enforced today; `multi_currency` and `ai_drafting` are modelled but not
 * advertised as a tier difference until each surface ships (`docs/DECISIONS.md`
 * honesty note).
 *
 * `crm` is Pro-only (D1). H1 removed it because a data-layer gate would break
 * the browser boundary: the M6a pipeline's reads/writes ran in the browser and
 * a member cannot read the workspace owner's entitlement under RLS. G2 restores
 * it honestly — the pipeline now reaches its data through server routes that
 * resolve the **owner** and check `crm` with the same owner-capability read the
 * delivery gate uses, so a member of a Pro workspace stays allowed.
 */
export const CAPABILITIES = [
	"delivery",
	"team_roles",
	"multi_currency",
	"ai_drafting",
	"crm",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/**
 * Monthly prices in whole naira (author, 2026-12-04). Kept here so the plan
 * panel, pricing copy and checkout cannot drift.
 */
export const PLAN_PRICES_NGN = {
	starter: 6_000,
	pro: 14_000,
} as const;

/**
 * Annual prices in whole naira (author, 2026-12-05): a real 20 % saving over
 * twelve monthly payments. Monthly stays an option. Kept here so the catalog,
 * the plan panel and the marketing copy cannot drift; the math is pinned in
 * `bachs-plans.test.ts`.
 */
export const PLAN_ANNUAL_PRICES_NGN = {
	starter: 57_600,
	pro: 134_400,
} as const;

/** The annual saving built into `PLAN_ANNUAL_PRICES_NGN`, in whole percent. */
export const ANNUAL_SAVING_PERCENT = 20;

/** A billing period a purchasable plan can be sold on. */
export type PlanPeriod = "monthly" | "annual";

/** A purchasable tier. `free` and `internal` are never sold. */
export type PurchasablePlanId = "starter" | "pro";

export type PlanDefinition = {
	id: PurchasablePlanId;
	name: string;
	/** NGN per month, paid monthly. */
	monthly: number;
	/** NGN total, paid once for twelve months. */
	annual: number;
	/** The annual total expressed per month, for honest comparison copy. */
	annualMonthly: number;
	/** Saving versus paying monthly for a year, in whole percent. */
	savingPercent: number;
};

/**
 * The plan catalog. Starter's only difference is delivery; Pro adds delivery
 * plus wider team roles (the reserved capabilities are modelled but never
 * advertised until each ships — `docs/DECISIONS.md` honesty note).
 */
export const STARTER_PLAN: PlanDefinition = {
	id: "starter",
	name: "Invoicly Starter",
	monthly: PLAN_PRICES_NGN.starter,
	annual: PLAN_ANNUAL_PRICES_NGN.starter,
	annualMonthly: 4_800,
	savingPercent: ANNUAL_SAVING_PERCENT,
};

export const PRO_PLAN: PlanDefinition = {
	id: "pro",
	name: "Invoicly Pro",
	monthly: PLAN_PRICES_NGN.pro,
	annual: PLAN_ANNUAL_PRICES_NGN.pro,
	annualMonthly: 11_200,
	savingPercent: ANNUAL_SAVING_PERCENT,
};

export const PLAN_CATALOG: Record<PurchasablePlanId, PlanDefinition> = {
	starter: STARTER_PLAN,
	pro: PRO_PLAN,
};

/** True for a `(plan)` a customer may buy today. */
export function isPurchasablePlan(value: unknown): value is PurchasablePlanId {
	return value === "starter" || value === "pro";
}

/** True for a `(period)` the checkout may price. */
export function isPlanPeriod(value: unknown): value is PlanPeriod {
	return value === "monthly" || value === "annual";
}

/** The NGN amount in whole naira for a purchasable `(plan, period)` pair. */
export function planAmount(
	plan: PurchasablePlanId,
	period: PlanPeriod,
): number {
	const definition = PLAN_CATALOG[plan];
	return period === "annual" ? definition.annual : definition.monthly;
}

const CAPABILITIES_BY_PLAN: Record<PlanId, readonly Capability[]> = {
	free: [],
	starter: ["delivery"],
	pro: ["delivery", "team_roles", "multi_currency", "ai_drafting", "crm"],
	internal: ["delivery", "team_roles", "multi_currency", "ai_drafting", "crm"],
};

export type CapabilityInput = {
	/**
	 * The **effective** status: apply `effectiveStatus` first so a lapsed
	 * trial or paid period resolves to Free rather than to its stored status.
	 */
	status: EntitlementStatus;
	plan: string | null | undefined;
};

/**
 * Map a status/plan pair to exactly one modelled plan. Every pair is explicit:
 *
 *   * `internal` status keeps operator access regardless of `plan`;
 *   * `trial` and `expired` are Free-tier for capabilities (D1);
 *   * an `active` row resolves only `pro` / `starter` / `free`;
 *   * an unknown or null plan on an active row resolves to **Free**, never Pro.
 */
export function resolvePlanId({ status, plan }: CapabilityInput): PlanId {
	if (status === "internal") return "internal";
	if (status !== "active") return "free";
	if (plan === "pro") return "pro";
	if (plan === "starter") return "starter";
	// `free`, null and anything unrecognised fail closed to Free.
	return "free";
}

/**
 * The capabilities granted by a status/plan pair, in canonical order. This is
 * the single source of truth for the delivery gate (M2) and team-role invites.
 */
export function capabilitiesFor(input: CapabilityInput): Capability[] {
	return [...CAPABILITIES_BY_PLAN[resolvePlanId(input)]];
}

/** True when the effective status/plan pair grants `capability`. */
export function hasCapability(
	input: CapabilityInput,
	capability: Capability,
): boolean {
	return CAPABILITIES_BY_PLAN[resolvePlanId(input)].includes(capability);
}

/** App-shaped entitlement (camelCase, ISO timestamps). */
export type AccountEntitlement = {
	ownerId: string;
	status: EntitlementStatus;
	trialStartedAt: string | null;
	trialEndsAt: string | null;
	plan: string | null;
	paidUntil: string | null;
	/**
	 * Standard invoices the owner has issued across every workspace it owns.
	 * Optional: the entitlement row itself does not store it, so the UI reads it
	 * from `current_owner_issued_invoice_count()` and attaches it. When absent
	 * the ceiling is treated as unknown (not reached) and the database remains
	 * the only gate.
	 */
	issuedInvoiceCount?: number | null;
	createdAt: string;
	updatedAt: string;
};

function toTime(value: string | null | undefined): number | null {
	if (!value) return null;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : null;
}

/** True while a `trial` row's window is still open. */
export function isTrialActive(
	entitlement: AccountEntitlement,
	now: number = Date.now(),
): boolean {
	if (entitlement.status !== "trial") return false;
	const endsAt = toTime(entitlement.trialEndsAt);
	return endsAt !== null && endsAt > now;
}

/**
 * True when a live trial has issued its full allotment. The count is optional:
 * an unknown count never blocks the UI (the database guard is the real gate).
 */
export function isTrialInvoiceCapReached(
	entitlement: AccountEntitlement | null | undefined,
): boolean {
	if (!entitlement || entitlement.status !== "trial") return false;
	const count = entitlement.issuedInvoiceCount;
	if (typeof count !== "number" || !Number.isFinite(count)) return false;
	return count >= TRIAL_INVOICE_CAP;
}

/**
 * Why the account is read-only, for accurate copy. `null` when writes are
 * allowed (or the row is still unknown, in which case the DB guard decides).
 */
export type ReadOnlyReason =
	| "trial_ended"
	| "invoice_limit"
	| "plan_ended"
	| null;

export function readOnlyReason(
	entitlement: AccountEntitlement | null | undefined,
	now: number = Date.now(),
): ReadOnlyReason {
	if (!entitlement) return null;
	if (entitlement.status === "internal") return null;
	if (entitlement.status === "active") {
		const paidUntil = toTime(entitlement.paidUntil);
		return paidUntil !== null && paidUntil > now ? null : "plan_ended";
	}
	if (entitlement.status === "trial") {
		if (!isTrialActive(entitlement, now)) return "trial_ended";
		if (isTrialInvoiceCapReached(entitlement)) return "invoice_limit";
		return null;
	}
	return "trial_ended";
}

/**
 * The status after the clock and the invoice ceiling are applied. A `trial`
 * row past its end **or at its issued-invoice cap** is `expired`; an `active`
 * row past `paid_until` is `expired`. `internal` never expires. The stored
 * `status` is the operator's intent; this is the truth the UI and the guard
 * agree on.
 */
export function effectiveStatus(
	entitlement: AccountEntitlement,
	now: number = Date.now(),
): EntitlementStatus {
	if (entitlement.status === "internal") return "internal";
	if (entitlement.status === "active") {
		// An active row must carry an end instant. The DB guard rejects a NULL
		// `paid_until` ("null period"), so a null here is treated as expired
		// rather than never-expiring, keeping the UI aligned with enforcement.
		const paidUntil = toTime(entitlement.paidUntil);
		return paidUntil !== null && paidUntil > now ? "active" : "expired";
	}
	if (entitlement.status === "trial") {
		if (!isTrialActive(entitlement, now)) return "expired";
		if (isTrialInvoiceCapReached(entitlement)) return "expired";
		return "trial";
	}
	return "expired";
}

/**
 * Whether tenant writes are blocked. A missing entitlement (not loaded yet, or
 * an account that never created a workspace) is **not** blocked here — the DB
 * guard is the real gate and fails closed only on an explicit expired row.
 */
export function isWriteBlocked(
	entitlement: AccountEntitlement | null | undefined,
	now: number = Date.now(),
): boolean {
	if (!entitlement) return false;
	return effectiveStatus(entitlement, now) === "expired";
}

/**
 * Whether the automatic reminder sweep may run for this account.
 *
 * Time-based on purpose: this mirrors the question "what happens when the
 * trial expires?" — a lapsed trial or paid period pauses scanning, queueing
 * and sending. Already-queued email stays queued and resumes on upgrade.
 *
 * A **missing row fails open**, exactly like the database guard, so a member
 * who owns no workspace (and therefore has no entitlement row) is not
 * silently denied reminders. The invoice ceiling is deliberately not part of
 * this predicate: invoices already issued should still be followed up until
 * the account's clock actually ends.
 */
export function isReminderSendingAllowed(
	entitlement: AccountEntitlement | null | undefined,
	now: number = Date.now(),
): boolean {
	if (!entitlement) return true;
	if (entitlement.status === "internal") return true;
	if (entitlement.status === "active") {
		const paidUntil = toTime(entitlement.paidUntil);
		return paidUntil !== null && paidUntil > now;
	}
	if (entitlement.status === "trial") {
		const endsAt = toTime(entitlement.trialEndsAt);
		return endsAt !== null && endsAt > now;
	}
	return false;
}

/** Whole days left in the trial, rounded up; `0` once it has lapsed. */
export function trialDaysRemaining(
	entitlement: AccountEntitlement | null | undefined,
	now: number = Date.now(),
): number {
	if (!entitlement || entitlement.status !== "trial") return 0;
	const endsAt = toTime(entitlement.trialEndsAt);
	if (endsAt === null) return 0;
	const remaining = endsAt - now;
	return remaining <= 0 ? 0 : Math.ceil(remaining / DAY_MS);
}

/** The status to show in the UI (null when the row is still loading). */
export function entitlementDisplayStatus(
	entitlement: AccountEntitlement | null | undefined,
	now: number = Date.now(),
): EntitlementStatus | null {
	if (!entitlement) return null;
	return effectiveStatus(entitlement, now);
}
