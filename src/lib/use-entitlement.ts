import { useQuery } from "@tanstack/react-query";
import { authClient } from "#/lib/auth-client";
import {
	type AccountEntitlement,
	type EntitlementStatus,
	entitlementDisplayStatus,
	isWriteBlocked,
	trialDaysRemaining as remainingTrialDays,
} from "#/lib/entitlement";
import { useSupabaseSession } from "#/lib/supabase-session";
import { canMutateWorkspace, useWorkspaceRole } from "#/lib/workspace-role";
import { getMyEntitlement } from "#/server/data/entitlements";

export type UseEntitlementResult = {
	entitlement: AccountEntitlement | null;
	/** Clock-applied status for display; null until the row resolves. */
	status: EntitlementStatus | null;
	isReadOnly: boolean;
	trialDaysRemaining: number;
	isPending: boolean;
	isError: boolean;
	/** Force a re-read (used after returning from the Bachs checkout). */
	refetch: () => void;
};

/**
 * The signed-in owner's entitlement. Read through the RLS-scoped client, so a
 * member who owns no workspace resolves to `null` (the DB write guard still
 * protects the workspace owner's account).
 */
export function useEntitlement(): UseEntitlementResult {
	const { data: session } = authClient.useSession();
	const userId = session?.user.id;
	const { client, invoiclyUserId } = useSupabaseSession(userId);
	const query = useQuery({
		queryKey: ["account-entitlement", invoiclyUserId ?? "none"],
		queryFn: () => {
			if (!client || !invoiclyUserId)
				throw new Error("Supabase session unavailable.");
			return getMyEntitlement(client, invoiclyUserId);
		},
		enabled: Boolean(client && invoiclyUserId),
		staleTime: 60_000,
	});

	const entitlement = query.data ?? null;
	return {
		entitlement,
		status: entitlementDisplayStatus(entitlement),
		isReadOnly: isWriteBlocked(entitlement),
		trialDaysRemaining: remainingTrialDays(entitlement),
		isPending: query.isPending,
		isError: query.isError,
		// react-query keeps `refetch` stable; expose it as a fire-and-forget.
		refetch: query.refetch,
	};
}

/**
 * The single write gate for the dashboard: the caller must be an owner/member
 * (the existing viewer rule) **and** the account must not be read-only. The
 * database enforces the same rule, so this only chooses whether to render
 * create/edit/delete controls.
 */
export function useCanWrite(): boolean {
	const role = useWorkspaceRole();
	const { isReadOnly } = useEntitlement();
	return canMutateWorkspace(role) && !isReadOnly;
}
