import { useQuery } from "@tanstack/react-query";
import { authClient } from "#/lib/auth-client";

export type WorkspaceDeliveryCapability = {
	allowed: boolean;
	planId: "free" | "starter" | "pro" | "internal" | null;
};

/**
 * M2 — the WORKSPACE's delivery capability, not the acting user's own row.
 *
 * A member of a Pro workspace owns no entitlement row, so `useEntitlement`
 * (RLS-scoped to the caller) would wrongly hide the share/send controls. This
 * reads the server's decision from `GET /api/entitlement/delivery`, which uses
 * the same owner-resolving `requireDeliveryCapability` as the delivery routes.
 * The server stays the authority; this only chooses whether to render a control.
 *
 * A missing session, a failed read, or a pending read all return `allowed:
 * false` so the UI never offers what the server would refuse. `isError` is
 * surfaced separately so a consumer can say "could not check" rather than
 * wrongly tell a Pro workspace that delivery is a paid feature.
 */
export function useWorkspaceDeliveryCapability(): {
	allowed: boolean;
	planId: WorkspaceDeliveryCapability["planId"];
	isPending: boolean;
	isError: boolean;
	/** Retry a failed read (H-4: a failed read must not read as "no plan"). */
	refetch: () => Promise<unknown>;
} {
	const { data: session } = authClient.useSession();
	const userId = session?.user?.id;

	const query = useQuery({
		queryKey: ["workspace-delivery-capability", userId ?? "none"],
		queryFn: async (): Promise<WorkspaceDeliveryCapability> => {
			const response = await fetch("/api/entitlement/delivery", {
				credentials: "include",
			});
			if (!response.ok) {
				throw new Error("Could not read the delivery capability.");
			}
			const body = (await response.json()) as {
				allowed?: unknown;
				planId?: unknown;
			};
			const planId =
				body.planId === "starter" ||
				body.planId === "pro" ||
				body.planId === "internal"
					? body.planId
					: "free";
			return { allowed: body.allowed === true, planId };
		},
		enabled: Boolean(userId),
		staleTime: 60_000,
	});

	return {
		allowed: query.data?.allowed === true,
		planId: query.data?.planId ?? null,
		isPending: query.isPending,
		isError: query.isError,
		refetch: query.refetch,
	};
}
