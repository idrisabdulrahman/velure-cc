import { createFileRoute } from "@tanstack/react-router";
import {
	CapabilityRequiredError,
	requireWorkspaceCapability,
} from "#/server/capability-gate";
import { resolveActiveWorkspaceId } from "#/server/data/workspaces";
import { getInvoiceUserContext } from "#/server/invoice-repository";
import { withRequestObservability } from "#/server/observability";

/**
 * G2 — the workspace's capabilities, for the UI.
 *
 * The acting user's own `account_entitlements` row is not enough: a MEMBER of a
 * Pro workspace owns no entitlement row, so reading it would hide the pipeline
 * even though the server allows the member to use it. This endpoint answers
 * from the verified session with the same owner-resolving
 * `requireWorkspaceCapability` the pipeline routes use, so the board mirrors the
 * true decision instead of under-offering.
 *
 * Read-only: it never writes. A missing workspace or a refused plan returns
 * `allowed: false` rather than an error so the UI can render the honest upgrade
 * prompt. `allowed` is the requested capability (`crm`); `capabilities` carries
 * the full granted set for a caller that wants it.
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
			return Response.json({
				ok: true,
				allowed: false,
				capability: "crm",
				planId: "free",
				capabilities: [],
			});
		}

		try {
			const decision = await requireWorkspaceCapability({
				client: context.client,
				userId: context.userId,
				workspaceId,
				capability: "crm",
				requestId,
				resource: "crm_capability",
			});
			return Response.json({
				ok: true,
				allowed: true,
				capability: "crm",
				planId: decision.planId,
				capabilities: decision.capabilities,
			});
		} catch (error) {
			if (error instanceof CapabilityRequiredError) {
				return Response.json({
					ok: true,
					allowed: false,
					capability: "crm",
					planId: error.planId,
					capabilities: [],
				});
			}
			throw error;
		}
	},
);

export const handlers = { GET: handle };

export const Route = createFileRoute("/api/entitlement/capabilities")({
	server: { handlers },
});
