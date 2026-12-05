import { useQuery } from "@tanstack/react-query";
import { authClient } from "#/lib/auth-client";
import { CAPABILITIES, type Capability } from "#/lib/entitlement";

export type WorkspacePlanId = "free" | "starter" | "pro" | "internal" | null;

export type WorkspaceCapabilities = {
	planId: WorkspacePlanId;
	capabilities: Capability[];
};

const KNOWN = new Set<string>(CAPABILITIES);

function toCapabilities(value: unknown): Capability[] {
	if (!Array.isArray(value)) return [];
	return value.filter(
		(entry): entry is Capability =>
			typeof entry === "string" && KNOWN.has(entry),
	);
}

/**
 * G2 — the WORKSPACE's capabilities, not the acting user's own row.
 *
 * A member of a Pro workspace owns no entitlement row, so reading it directly
 * (`useEntitlement`) would hide the Pro-only pipeline even though the server
 * allows the member. This reads the server's decision from
 * `GET /api/entitlement/capabilities`, which uses the same owner-resolving
 * `requireWorkspaceCapability` as the pipeline routes. The server stays the
 * authority; this only chooses whether to render the board.
 *
 * A missing session, a failed read, or a pending read all resolve to an empty
 * set so the UI never offers what the server would refuse.
 */
export function useWorkspaceCapabilities(): {
	capabilities: Capability[];
	planId: WorkspacePlanId;
	isPending: boolean;
	isError: boolean;
	hasCapability: (capability: Capability) => boolean;
} {
	const { data: session } = authClient.useSession();
	const userId = session?.user?.id;

	const query = useQuery({
		queryKey: ["workspace-capabilities", userId ?? "none"],
		queryFn: async (): Promise<WorkspaceCapabilities> => {
			const response = await fetch("/api/entitlement/capabilities", {
				credentials: "include",
			});
			if (!response.ok) {
				throw new Error("Could not read the workspace capabilities.");
			}
			const body = (await response.json()) as {
				planId?: unknown;
				capabilities?: unknown;
			};
			const planId =
				body.planId === "starter" ||
				body.planId === "pro" ||
				body.planId === "internal"
					? body.planId
					: "free";
			return { planId, capabilities: toCapabilities(body.capabilities) };
		},
		enabled: Boolean(userId),
		staleTime: 60_000,
	});

	const capabilities = query.data?.capabilities ?? [];
	return {
		capabilities,
		planId: query.data?.planId ?? null,
		isPending: query.isPending,
		isError: query.isError,
		hasCapability: (capability: Capability) =>
			capabilities.includes(capability),
	};
}
