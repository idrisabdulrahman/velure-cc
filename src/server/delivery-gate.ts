import { effectiveStatus, hasCapability } from "#/lib/entitlement";
import { getMyEntitlement, rowToEntitlement } from "./data/entitlements";
import type { Supabase } from "./data/workspaces";
import {
	type CapabilityDecision,
	CapabilityRequiredError,
	requireCapability,
} from "./entitlement-gate";
import { getSupabaseAdminClient } from "./supabase";

// Re-exported so a route imports the gate + its typed error from one module.
export { CapabilityRequiredError } from "./entitlement-gate";

/**
 * M2 — the delivery gate.
 *
 * One thin layer over M1's `requireCapability`. It exists only to solve M1's
 * stated caveat: the acting user's RLS client cannot read the **workspace
 * owner's** `account_entitlements` row, so a member sending on a Pro workspace
 * would fail closed. Here the owner is resolved from the workspace row and the
 * entitlement is read through a server-scoped client (service role, or the
 * caller's client when the service-role key is absent in dev/test — where the
 * caller is the owner or the in-memory double has no RLS).
 *
 * There is no second capability rule: the decision, the typed error and the
 * audit log all come from M1. Nothing here is ever read from a request body.
 */

/**
 * A client that can read the workspace owner's entitlement. Production uses the
 * service-role client; if the key is absent (local/dev/tests) the caller's
 * client is used, which still fails closed for a real member behind RLS.
 */
export function serverScopedClient(fallback: Supabase): Supabase {
	try {
		return getSupabaseAdminClient() as unknown as Supabase;
	} catch {
		return fallback;
	}
}

/**
 * The account that owns `workspaceId`. Read through the server-scoped client
 * because a member may not see the owner column under RLS; the workspace id
 * itself must already come from the verified session or an RLS-scoped read.
 */
export async function resolveWorkspaceOwnerId(
	client: Supabase,
	workspaceId: string,
): Promise<string | null> {
	const { data, error } = await client
		.from("workspaces")
		.select("owner_id")
		.eq("id", workspaceId)
		.maybeSingle();
	if (error) throw error;
	return data?.owner_id ?? null;
}

/** Resolve an owner id to the delivery decision — `false` on any read error. */
export async function ownerHasDeliveryCapability(
	client: Supabase,
	ownerId: string,
	now: number = Date.now(),
): Promise<boolean> {
	try {
		const entitlement = await getMyEntitlement(client, ownerId);
		if (!entitlement) return false;
		return hasCapability(
			{ status: effectiveStatus(entitlement, now), plan: entitlement.plan },
			"delivery",
		);
	} catch {
		// Fail closed: an unreadable entitlement never becomes a grant.
		return false;
	}
}

/**
 * The subset of `ownerIds` that may deliver, read in ONE batched query. Used by
 * the bounded server jobs (scheduled dispatch, reminder sweep) so a delivery
 * check never multiplies subrequests per row. Missing rows and read errors fail
 * closed (absent from the returned set).
 */
export async function ownersWithDeliveryCapability(
	client: Supabase,
	ownerIds: readonly string[],
	now: number = Date.now(),
): Promise<Set<string>> {
	const allowed = new Set<string>();
	if (ownerIds.length === 0) return allowed;
	try {
		const { data, error } = await client
			.from("account_entitlements")
			.select(
				"owner_id,status,trial_started_at,trial_ends_at,plan,paid_until,renewal_reminder_sent_for,trial_reminder_sent_for,trial_lapsed_notice_sent_at,created_at,updated_at",
			)
			.in("owner_id", ownerIds);
		if (error) return allowed;
		for (const row of data ?? []) {
			const entitlement = rowToEntitlement(row);
			if (
				hasCapability(
					{ status: effectiveStatus(entitlement, now), plan: entitlement.plan },
					"delivery",
				)
			) {
				allowed.add(entitlement.ownerId);
			}
		}
	} catch {
		// Fail closed: a transient read error must never become a grant.
	}
	return allowed;
}

/**
 * Require `delivery` for the account that owns `workspaceId`.
 *
 * The owner is resolved server-side from the workspace row; the entitlement is
 * read once through the server-scoped client. Throws the M1
 * `CapabilityRequiredError` (`code: "CAPABILITY_REQUIRED"`) when the account
 * cannot deliver, including when the workspace or owner cannot be resolved.
 */
export async function requireDeliveryCapability(
	input: {
		client: Supabase;
		userId: string;
		workspaceId: string;
		requestId?: string;
		resource?: string;
	},
	now: number = Date.now(),
): Promise<CapabilityDecision> {
	const server = serverScopedClient(input.client);
	const ownerId = await resolveWorkspaceOwnerId(server, input.workspaceId);
	if (!ownerId) {
		// No owner means no account to grant delivery — fail closed.
		throw new CapabilityRequiredError({
			capability: "delivery",
			status: "expired",
			plan: null,
			planId: "free",
		});
	}
	return requireCapability(
		{
			client: server,
			userId: input.userId,
			workspaceId: input.workspaceId,
			ownerId,
			requestId: input.requestId,
			resource: input.resource ?? "invoice_delivery",
		},
		"delivery",
		now,
	);
}
