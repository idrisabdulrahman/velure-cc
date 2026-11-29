import type { AccountEntitlement } from "#/lib/entitlement";
import { getSupabaseAdminClient } from "#/server/supabase";
import { rowToEntitlement } from "./entitlements";

/**
 * Server-admin entitlement fulfilment. Imported only by the Bachs webhook, so
 * the service-role client never reaches a browser bundle.
 *
 * The RPC is monotonic and idempotent: `paid_until` never moves backwards, an
 * `internal` row is never downgraded, and replaying the same checkout (same
 * `paidUntil`) is a no-op in effect. The RPC owns the row so concurrent
 * webhook deliveries cannot interleave a read-then-write.
 */
export async function grantPaidEntitlement(args: {
	ownerId: string;
	plan: string;
	paidUntil: string;
}): Promise<AccountEntitlement> {
	const client = getSupabaseAdminClient();
	const { data, error } = await client.rpc("grant_plan_entitlement", {
		p_owner_id: args.ownerId,
		p_plan: args.plan,
		p_paid_until: args.paidUntil,
	});
	if (error) throw error;
	if (!data) throw new Error("grant_plan_entitlement returned no row.");
	return rowToEntitlement(data);
}
