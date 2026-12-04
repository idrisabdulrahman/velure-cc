import { effectiveStatus, hasCapability } from "#/lib/entitlement";
import { getMyEntitlement } from "#/server/data/entitlements";
import type { Supabase } from "#/server/data/workspaces";
import {
	resolveWorkspaceOwnerId,
	serverScopedClient,
} from "#/server/delivery-gate";
import {
	type CapabilityDecision,
	CapabilityRequiredError,
	requireCapability,
} from "#/server/entitlement-gate";

/**
 * M5 — the AI-drafting capability gate.
 *
 * One thin layer over M1's `requireCapability`, exactly like the M2 delivery
 * gate: the acting user's RLS client cannot read the workspace **owner's**
 * `account_entitlements` row, so the owner is resolved from the workspace row
 * (never the request body) and the entitlement is read through the
 * server-scoped client. `ai_drafting` is already modelled in
 * `src/lib/entitlement.ts` (Pro); this is not a second capability rule.
 */
export async function requireAiDraftingCapability(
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
		throw new CapabilityRequiredError({
			capability: "ai_drafting",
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
			resource: input.resource ?? "ai_drafting",
		},
		"ai_drafting",
		now,
	);
}

/**
 * Read-only capability check for the settings UI. Does not log and never
 * throws: a missing row or a read error fails closed to `false`.
 */
export async function ownerHasAiDraftingCapability(
	client: Supabase,
	ownerId: string,
	now: number = Date.now(),
): Promise<boolean> {
	try {
		const entitlement = await getMyEntitlement(client, ownerId);
		if (!entitlement) return false;
		return hasCapability(
			{ status: effectiveStatus(entitlement, now), plan: entitlement.plan },
			"ai_drafting",
		);
	} catch {
		return false;
	}
}
