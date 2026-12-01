import { useQuery } from "@tanstack/react-query";
import { authClient } from "#/lib/auth-client";
import {
	type AccountEntitlement,
	type EntitlementStatus,
	entitlementDisplayStatus,
	isWriteBlocked,
	type ReadOnlyReason,
	readOnlyReason as readOnlyReasonFor,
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
	/** Why writes are blocked, for precise copy; null when they are not. */
	readOnlyReason: ReadOnlyReason;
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
 *
 * The trial invoice count is read from `current_owner_issued_invoice_count()`
 * (own account only) and attached to the row so the UI can explain the
 * ceiling. If that read fails the count stays unknown and the UI does not
 * claim the ceiling was reached; the database guard is still the real gate.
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
	const usage = useQuery({
		queryKey: ["account-issued-invoices", invoiclyUserId ?? "none"],
		queryFn: async () => {
			if (!client || !invoiclyUserId)
				throw new Error("Supabase session unavailable.");
			const { data, error } = await client.rpc(
				"current_owner_issued_invoice_count",
			);
			if (error) throw error;
			return typeof data === "number" ? data : null;
		},
		enabled: Boolean(client && invoiclyUserId),
		staleTime: 60_000,
	});

	const entitlement: AccountEntitlement | null = query.data
		? { ...query.data, issuedInvoiceCount: usage.data ?? null }
		: null;
	return {
		entitlement,
		status: entitlementDisplayStatus(entitlement),
		isReadOnly: isWriteBlocked(entitlement),
		readOnlyReason: readOnlyReasonFor(entitlement),
		trialDaysRemaining: remainingTrialDays(entitlement),
		isPending: query.isPending,
		isError: query.isError,
		// react-query keeps `refetch` stable; expose it as a fire-and-forget.
		refetch: () => {
			void query.refetch();
			void usage.refetch();
		},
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
