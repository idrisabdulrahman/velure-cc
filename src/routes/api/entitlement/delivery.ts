import { createFileRoute } from "@tanstack/react-router";
import { resolveActiveWorkspaceId } from "#/server/data/workspaces";
import {
	CapabilityRequiredError,
	requireDeliveryCapability,
} from "#/server/delivery-gate";
import { getInvoiceUserContext } from "#/server/invoice-repository";
import { withRequestObservability } from "#/server/observability";

/**
 * M2 — the workspace's delivery capability, for the UI.
 *
 * The acting user's own `account_entitlements` row is not enough: a MEMBER of a
 * Pro workspace owns no entitlement row, so `useEntitlement` would show them the
 * upgrade notice even though the server allows them to deliver. This endpoint
 * answers from the verified session with the same `requireDeliveryCapability`
 * the delivery routes use (workspace owner resolved server-side, service-role
 * read), so the share UI mirrors the true decision instead of under-offering.
 *
 * Read-only: it never mints, sends or writes. A missing workspace or a refused
 * plan returns `allowed: false` rather than an error so the UI can render the
 * honest upgrade prompt.
 */
export const handle = withRequestObservability(
	async (requestId: string, { request }: { request: Request }) => {
		const context = await getInvoiceUserContext(request);
		if (!context) {
			return Response.json(
				{ ok: false, error: "Authentication required." },
				{ status: 401 },
			);
		}

		const workspaceId = await resolveActiveWorkspaceId(
			context.client,
			context.userId,
		);
		if (!workspaceId) {
			return Response.json({ ok: true, allowed: false, planId: "free" });
		}

		try {
			const decision = await requireDeliveryCapability({
				client: context.client,
				userId: context.userId,
				workspaceId,
				requestId,
				resource: "delivery_capability",
			});
			return Response.json({
				ok: true,
				allowed: true,
				planId: decision.planId,
			});
		} catch (error) {
			if (error instanceof CapabilityRequiredError) {
				return Response.json({
					ok: true,
					allowed: false,
					planId: error.planId,
				});
			}
			throw error;
		}
	},
);

export const handlers = { GET: handle };

export const Route = createFileRoute("/api/entitlement/delivery")({
	server: { handlers },
});
