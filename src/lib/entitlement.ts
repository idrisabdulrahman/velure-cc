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

export type EntitlementStatus = "trial" | "active" | "expired" | "internal";

/** App-shaped entitlement (camelCase, ISO timestamps). */
export type AccountEntitlement = {
	ownerId: string;
	status: EntitlementStatus;
	trialStartedAt: string | null;
	trialEndsAt: string | null;
	plan: string | null;
	paidUntil: string | null;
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
 * The status after the clock is applied. A `trial` row past its end is
 * `expired`; an `active` row past `paid_until` is `expired`. `internal`
 * never expires. The stored `status` is the operator's intent; this is the
 * truth the UI and the guard agree on.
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
		return isTrialActive(entitlement, now) ? "trial" : "expired";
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
