import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ownerHasAiDraftingCapability } from "#/server/ai/gate";
import { readAiDraftingOptIn, setAiDraftingOptIn } from "#/server/ai/opt-in";
import { resolveActiveWorkspaceId } from "#/server/data/workspaces";
import {
	resolveWorkspaceOwnerId,
	serverScopedClient,
} from "#/server/delivery-gate";
import { getInvoiceUserContext } from "#/server/invoice-repository";
import {
	logServerEvent,
	withRequestObservability,
} from "#/server/observability";

/**
 * M5 — GET/POST /api/ai/opt-in.
 *
 * The per-workspace AI drafting opt-in (default off). Identity and workspace
 * come from the verified session; the write is OWNER-only (resolved
 * server-side), so a plain member can read the state but never change it. No
 * provider call and no invoice is touched here.
 */

const bodySchema = z.object({ enabled: z.boolean() });

async function loadWorkspace(request: Request) {
	const context = await getInvoiceUserContext(request);
	if (!context) return null;
	const workspaceId = await resolveActiveWorkspaceId(
		context.client,
		context.userId,
	);
	if (!workspaceId) return null;
	const ownerId = await resolveWorkspaceOwnerId(
		serverScopedClient(context.client),
		workspaceId,
	);
	return { context, workspaceId, ownerId };
}

export const getHandler = withRequestObservability(
	async (_requestId: string, { request }: { request: Request }) => {
		const loaded = await loadWorkspace(request);
		if (!loaded) {
			return Response.json(
				{ ok: false, error: "Authentication required." },
				{ status: 401 },
			);
		}
		const { context, workspaceId, ownerId } = loaded;
		const enabled = await readAiDraftingOptIn(context.client, workspaceId);
		const owner = ownerId === context.userId;
		const planAllowed = ownerId
			? await ownerHasAiDraftingCapability(
					serverScopedClient(context.client),
					ownerId,
				)
			: false;
		return Response.json({ ok: true, enabled, owner, planAllowed });
	},
);

export const postHandler = withRequestObservability(
	async (requestId: string, { request }: { request: Request }) => {
		const loaded = await loadWorkspace(request);
		if (!loaded) {
			return Response.json(
				{ ok: false, error: "Authentication required." },
				{ status: 401 },
			);
		}
		const { context, workspaceId, ownerId } = loaded;
		if (ownerId !== context.userId) {
			return Response.json(
				{
					ok: false,
					code: "AI_DRAFT_OWNER_REQUIRED",
					error: "Only the workspace owner can change AI drafting.",
				},
				{ status: 403 },
			);
		}

		let payload: z.infer<typeof bodySchema>;
		try {
			payload = bodySchema.parse(await request.json());
		} catch {
			return Response.json(
				{ ok: false, error: "Invalid request body." },
				{ status: 400 },
			);
		}

		await setAiDraftingOptIn(context.client, workspaceId, payload.enabled);
		// Material workflow: actor, workspace, resource, action, result.
		logServerEvent("info", "ai.opt_in_changed", {
			requestId,
			actor: context.userId,
			workspaceId,
			resource: "workspace",
			action: "ai_drafting_opt_in",
			enabled: payload.enabled,
		});
		return Response.json({ ok: true, enabled: payload.enabled });
	},
);

export const handlers = { GET: getHandler, POST: postHandler };

export const Route = createFileRoute("/api/ai/opt-in")({
	server: { handlers },
});
