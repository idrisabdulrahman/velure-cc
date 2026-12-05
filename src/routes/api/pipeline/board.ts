import { createFileRoute } from "@tanstack/react-router";
import {
	CapabilityRequiredError,
	requireWorkspaceCapability,
} from "#/server/capability-gate";
import { getPipelineBoard } from "#/server/data/pipeline";
import { resolveActiveWorkspaceId } from "#/server/data/workspaces";
import { getInvoiceUserContext } from "#/server/invoice-repository";
import { withRequestObservability } from "#/server/observability";

/**
 * G2 — GET /api/pipeline/board, the CRM pipeline read.
 *
 * The board used to call its data layer directly from the browser, which put
 * the query surface in the client bundle and left `crm` unenforceable. It now
 * reads through this route: identity and the active workspace come from the
 * verified session, and the **workspace owner's** `crm` entitlement is checked
 * server-side (never the request body) before the data layer runs.
 *
 * A member of a Pro workspace is allowed — the decision is the owner's, exactly
 * like the M2 delivery gate. A Free or Starter workspace is refused with a
 * stable `CAPABILITY_REQUIRED` code so the UI can render an honest upgrade
 * state instead of a broken board.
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
			return Response.json(
				{ ok: false, error: "No active workspace." },
				{ status: 403 },
			);
		}

		try {
			await requireWorkspaceCapability({
				client: context.client,
				userId: context.userId,
				workspaceId,
				capability: "crm",
				requestId,
				resource: "pipeline_board",
			});
		} catch (error) {
			if (error instanceof CapabilityRequiredError) {
				return Response.json(
					{
						ok: false,
						code: error.code,
						capability: error.capability,
						planId: error.planId,
						error: error.reason,
					},
					{ status: 403 },
				);
			}
			throw error;
		}

		const board = await getPipelineBoard(context.client, context.userId);
		return Response.json({ ok: true, board });
	},
);

export const handlers = { GET: handle };

export const Route = createFileRoute("/api/pipeline/board")({
	server: { handlers },
});
