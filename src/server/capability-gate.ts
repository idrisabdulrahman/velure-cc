import type { Capability } from "#/lib/entitlement";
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

// Re-exported so a route imports a capability refusal and this gate together.
export { CapabilityRequiredError } from "#/server/entitlement-gate";

/**
 * G2 — the generic workspace capability gate.
 *
 * One thin layer over M1's `requireCapability`, exactly like the M2 delivery
 * gate and the M5 AI gate: the acting user's RLS client cannot read the
 * workspace **owner's** `account_entitlements` row, so the owner is resolved
 * from the workspace row (never the request body) and the entitlement is read
 * through the server-scoped client. This is not a second capability rule — the
 * model, the typed error and the audit log all come from M1.
 *
 * It exists so a new capability (`crm`, G2) does not grow a fourth bespoke
 * gate. A member of a Pro workspace is allowed because the decision is the
 * owner's, which is why H1 could not gate the pipeline in its data layer.
 */
export async function requireWorkspaceCapability(
	input: {
		client: Supabase;
		userId: string;
		workspaceId: string;
		capability: Capability;
		requestId?: string;
		resource?: string;
	},
	now: number = Date.now(),
): Promise<CapabilityDecision> {
	const server = serverScopedClient(input.client);
	const ownerId = await resolveWorkspaceOwnerId(server, input.workspaceId);
	if (!ownerId) {
		// No owner means no account to grant the capability — fail closed.
		throw new CapabilityRequiredError({
			capability: input.capability,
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
			resource: input.resource ?? input.capability,
		},
		input.capability,
		now,
	);
}
