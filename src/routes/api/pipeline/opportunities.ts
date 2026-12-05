import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
	CapabilityRequiredError,
	requireWorkspaceCapability,
} from "#/server/capability-gate";
import {
	archiveOpportunity,
	convertOpportunityToProforma,
	createOpportunity,
	moveOpportunityStage,
	updateOpportunity,
} from "#/server/data/pipeline";
import { resolveActiveWorkspaceId } from "#/server/data/workspaces";
import { getInvoiceUserContext } from "#/server/invoice-repository";
import { withRequestObservability } from "#/server/observability";

/**
 * G2 — POST /api/pipeline/opportunities, the CRM pipeline writes.
 *
 * The board used to call its data layer directly from the browser, which left
 * `crm` unenforceable (the member/owner entitlement read needs the server). All
 * writes now go through this route, gated on the **workspace owner's** `crm`
 * entitlement exactly like the board read.
 *
 * Identity, the active workspace and the caller's write role all come from the
 * verified session; the data layer re-checks the owner|member role and scopes
 * every query by the resolved workspace. A `viewer` (or a Free/Starter owner)
 * is refused server-side. Nothing tenant-bearing is read from the body: the
 * only body ids are the target row/stage, which the data layer resolves inside
 * the session workspace and fails closed on a foreign id.
 */
const title = z.string();
const value = z.number().nullable().optional();
const currency = z.string().optional();

const bodySchema = z.discriminatedUnion("action", [
	z.object({
		action: z.literal("create"),
		clientId: z.string().min(1),
		stageId: z.string().min(1).optional(),
		title,
		value,
		currency,
		notes: z.string().optional(),
	}),
	z.object({
		action: z.literal("update"),
		id: z.string().min(1),
		title: title.optional(),
		value,
		currency,
		notes: z.string().optional(),
	}),
	z.object({
		action: z.literal("move"),
		id: z.string().min(1),
		stageId: z.string().min(1),
	}),
	z.object({ action: z.literal("archive"), id: z.string().min(1) }),
	z.object({ action: z.literal("convert"), id: z.string().min(1) }),
]);

const NOT_FOUND = new Set([
	"Opportunity not found.",
	"Client not found.",
	"Pipeline stage not found.",
	"Customer not found.",
]);

// The data layer's own validation refusals. Anything else (a genuine database
// error) is left to the observability wrapper's correlated 500.
const BAD_REQUEST = new Set([
	"Opportunity title must be at least 2 characters long.",
	"Opportunity value must be a number.",
	"Opportunity value cannot be negative.",
	"Only a won opportunity can be converted to an invoice.",
	"This workspace has no pipeline stages.",
]);

function pipelineErrorResponse(error: unknown): Response | null {
	if (!(error instanceof Error)) return null;
	if (NOT_FOUND.has(error.message)) {
		return Response.json({ ok: false, error: error.message }, { status: 404 });
	}
	if (error.message.includes("permission")) {
		return Response.json({ ok: false, error: error.message }, { status: 403 });
	}
	if (BAD_REQUEST.has(error.message)) {
		return Response.json({ ok: false, error: error.message }, { status: 400 });
	}
	return null;
}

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
				resource: "pipeline_opportunities",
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

		let payload: z.infer<typeof bodySchema>;
		try {
			payload = bodySchema.parse(await request.json());
		} catch {
			return Response.json(
				{ ok: false, error: "Invalid request body." },
				{ status: 400 },
			);
		}

		try {
			switch (payload.action) {
				case "create": {
					const id = await createOpportunity(context.client, context.userId, {
						clientId: payload.clientId,
						stageId: payload.stageId,
						title: payload.title,
						value: payload.value,
						currency: payload.currency,
						notes: payload.notes,
					});
					return Response.json({ ok: true, id }, { status: 201 });
				}
				case "update": {
					const id = await updateOpportunity(
						context.client,
						context.userId,
						payload.id,
						{
							title: payload.title,
							value: payload.value,
							currency: payload.currency,
							notes: payload.notes,
						},
					);
					return Response.json({ ok: true, id });
				}
				case "move": {
					const id = await moveOpportunityStage(
						context.client,
						context.userId,
						payload.id,
						payload.stageId,
					);
					return Response.json({ ok: true, id });
				}
				case "archive": {
					const id = await archiveOpportunity(
						context.client,
						context.userId,
						payload.id,
					);
					return Response.json({ ok: true, id });
				}
				case "convert": {
					const result = await convertOpportunityToProforma(
						context.client,
						context.userId,
						payload.id,
					);
					return Response.json({
						ok: true,
						id: result.id,
						created: result.created,
					});
				}
			}
		} catch (error) {
			const mapped = pipelineErrorResponse(error);
			if (mapped) return mapped;
			// Unknown failure: let the observability wrapper produce a
			// correlated 500 rather than pretending it was a client error.
			throw error;
		}
	},
);

export const handlers = { POST: handle };

export const Route = createFileRoute("/api/pipeline/opportunities")({
	server: { handlers },
});
