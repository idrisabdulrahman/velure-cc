import type { SupabaseClient } from "@supabase/supabase-js";
import type { AccountEntitlement } from "#/lib/entitlement";
import type { Database } from "#/types/database.types";

/**
 * Browser-safe entitlement reads — one free-trial clock per owner account.
 *
 * This module is imported by `src/lib/use-entitlement.ts`, so it must never
 * reach the service-role client (`getSupabaseAdminClient`). The read is
 * RLS-scoped: a signed-in user may select only their own row. Server-side
 * fulfilment lives in `./entitlement-grants.ts`.
 */

export type Supabase = SupabaseClient<Database>;
type EntitlementRow =
	Database["public"]["Tables"]["account_entitlements"]["Row"];

export function rowToEntitlement(row: EntitlementRow): AccountEntitlement {
	return {
		ownerId: row.owner_id,
		status: row.status,
		trialStartedAt: row.trial_started_at,
		trialEndsAt: row.trial_ends_at,
		plan: row.plan,
		paidUntil: row.paid_until,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

/** The signed-in owner's own entitlement, or null when no row exists yet. */
export async function getMyEntitlement(
	client: Supabase,
	ownerId: string,
): Promise<AccountEntitlement | null> {
	const { data, error } = await client
		.from("account_entitlements")
		.select(
			"owner_id,status,trial_started_at,trial_ends_at,plan,paid_until,renewal_reminder_sent_for,trial_reminder_sent_for,trial_lapsed_notice_sent_at,created_at,updated_at",
		)
		.eq("owner_id", ownerId)
		.maybeSingle();
	if (error) throw error;
	return data ? rowToEntitlement(data) : null;
}
