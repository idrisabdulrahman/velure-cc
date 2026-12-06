import {
	type AccountEntitlement,
	type Capability,
	capabilitiesFor,
	type EntitlementStatus,
	effectiveStatus,
	type PlanId,
	resolvePlanId,
} from "#/lib/entitlement";
import { getMyEntitlement, type Supabase } from "#/server/data/entitlements";
import { logServerEvent } from "#/server/observability";

/**
 * The single server-side capability gate (M1).
 *
 * The capability model itself lives in `src/lib/entitlement.ts`; this module
 * only resolves the account that owns the workspace from the verified session
 * context, reads its entitlement **once**, and turns the decision into either
 * a typed success or a typed `CAPABILITY_REQUIRED` error. M2's delivery routes
 * call the same helper, so there is never a second entitlement decision.
 *
 * Trust boundary: `ctx` is built by the route from `getInvoiceUserContext` and
 * `getWorkspaceContext`. No field is ever read from the request body. A read
 * error or a missing row fails closed to Free, never to Pro.
 */

export const CAPABILITY_REQUIRED_CODE = "CAPABILITY_REQUIRED" as const;

/** The context a route derives from the verified session and workspace. */
export type CapabilityContext = {
	/** RLS-scoped Supabase client bound to the verified session. */
	client: Supabase;
	/** Verified Better Auth user id of the acting session. */
	userId: string;
	/** Session-resolved active workspace id (for the audit log). */
	workspaceId: string;
	/**
	 * The workspace owner account whose entitlement governs the workspace.
	 * Defaults to the acting user, which is correct for owner-only routes.
	 * A route acting for a non-owner must resolve this from the workspace row
	 * (never from the request body).
	 */
	ownerId?: string;
	/** Correlation id for the audit log, when the route has one. */
	requestId?: string;
	/** Log resource name, e.g. `workspace_members`. */
	resource?: string;
};

export type CapabilityDecision = {
	capability: Capability;
	planId: PlanId;
	status: EntitlementStatus;
	/** The row that was read, or null when none exists / the read failed. */
	entitlement: AccountEntitlement | null;
	capabilities: Capability[];
};

const CAPABILITY_REASON: Record<Capability, string> = {
	delivery: "Your current plan does not include invoice delivery.",
	team_roles: "Your current plan does not include member invitations.",
	multi_currency: "Your current plan does not include multi-currency invoices.",
	ai_drafting: "Your current plan does not include AI drafting.",
	crm: "Your current plan does not include the pipeline.",
};

/** Thrown when the account's effective plan lacks the requested capability. */
export class CapabilityRequiredError extends Error {
	readonly code = CAPABILITY_REQUIRED_CODE;
	readonly capability: Capability;
	readonly reason: string;
	readonly status: EntitlementStatus;
	readonly plan: string | null;
	readonly planId: PlanId;

	constructor(input: {
		capability: Capability;
		status: EntitlementStatus;
		plan: string | null;
		planId: PlanId;
	}) {
		super(CAPABILITY_REASON[input.capability]);
		this.name = "CapabilityRequiredError";
		this.capability = input.capability;
		this.reason = CAPABILITY_REASON[input.capability];
		this.status = input.status;
		this.plan = input.plan;
		this.planId = input.planId;
	}
}

/**
 * Require `capability` for the account behind `ctx`.
 *
 * Returns the decision when allowed. Throws {@link CapabilityRequiredError}
 * (stable `code` + short human `reason`) when the effective plan does not grant
 * it, when the row is missing, or when the read fails.
 */
export async function requireCapability(
	ctx: CapabilityContext,
	capability: Capability,
	now: number = Date.now(),
): Promise<CapabilityDecision> {
	const ownerId = ctx.ownerId ?? ctx.userId;
	const baseLog = {
		requestId: ctx.requestId,
		actor: ctx.userId,
		workspaceId: ctx.workspaceId,
		ownerId,
		resource: ctx.resource ?? "account_entitlement",
		action: "require_capability",
		capability,
	};

	let entitlement: AccountEntitlement | null = null;
	let readFailed = false;
	try {
		entitlement = await getMyEntitlement(ctx.client, ownerId);
	} catch {
		// The database is the enforcement boundary, but an unreadable row must
		// never become a grant. Fail closed to Free.
		readFailed = true;
	}

	// A missing row is Free-tier for capability purposes (unlike the write
	// guard, which fails open so an un-provisioned account can still create its
	// first workspace). `effectiveStatus` applies the trial clock and paid
	// period so a lapsed active row is Free too.
	const status: EntitlementStatus = entitlement
		? effectiveStatus(entitlement, now)
		: "expired";
	const plan = entitlement?.plan ?? null;
	const planId = resolvePlanId({ status, plan });
	const capabilities = capabilitiesFor({ status, plan });
	const allowed = capabilities.includes(capability);

	if (!allowed) {
		logServerEvent("warn", "entitlement.capability_denied", {
			...baseLog,
			result: readFailed ? "read_error" : "denied",
			status,
			plan,
			planId,
		});
		throw new CapabilityRequiredError({ capability, status, plan, planId });
	}

	logServerEvent("info", "entitlement.capability_allowed", {
		...baseLog,
		result: "allowed",
		status,
		plan,
		planId,
	});

	return { capability, planId, status, entitlement, capabilities };
}
