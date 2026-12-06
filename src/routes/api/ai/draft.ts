import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
	AI_DRAFT_DISABLED_CODE,
	AI_DRAFT_INVALID_CODE,
	AI_DRAFT_MAX_PROMPT_CHARS,
	AI_DRAFT_UNAVAILABLE_CODE,
	AiDraftIssuedError,
	AiDraftUnavailableError,
	assertAiDraftable,
	generateDraftSuggestions,
	resolveAiDraftProvider,
} from "#/server/ai/drafting";
import { requireAiDraftingCapability } from "#/server/ai/gate";
import {
	AI_DRAFTING_DISABLED_MESSAGE,
	readAiDraftingOptIn,
} from "#/server/ai/opt-in";
import { isInvoiceIssued } from "#/server/data/invoice-numbering";
import { getDerivedInvoiceStatus } from "#/server/data/invoices";
import { resolveActiveWorkspaceId } from "#/server/data/workspaces";
import { serverScopedClient } from "#/server/delivery-gate";
import { CapabilityRequiredError } from "#/server/entitlement-gate";
import { consumeUserAndWorkspaceRateLimit } from "#/server/http-security";
import {
	getAuthenticatedInvoiceById,
	getInvoiceUserContext,
} from "#/server/invoice-repository";
import {
	logServerEvent,
	withRequestObservability,
} from "#/server/observability";

/**
 * M5 — POST /api/ai/draft.
 *
 * Drafts line-item suggestions for an EXISTING draft, server-side only. The
 * endpoint, in order:
 *
 *   1. derives identity and workspace from the verified session (never the body);
 *   2. checks the per-workspace owner opt-in — off returns a clear
 *      `AI_DRAFTING_DISABLED`, never a model call;
 *   3. requires the workspace owner's Pro `ai_drafting` capability;
 *   4. applies a distributed fixed-window rate limit per user and per workspace;
 *   5. loads the invoice and REFUSES any document that is not a draft with the
 *      stable `AI_DRAFT_ISSUED` code — before any provider call;
 *   6. degrades to `AI_DRAFTING_UNAVAILABLE` when no binding is configured or the
 *      free allowance is exhausted.
 *
 * It never writes: suggestions are returned labelled with provenance and the
 * operator applies (and can undo) each one; the tax engine computes every amount
 * on save.
 */

const AI_DRAFT_USER_LIMIT = 20;
const AI_DRAFT_WORKSPACE_LIMIT = 60;
const AI_DRAFT_WINDOW_SECONDS = 3600;

const bodySchema = z.object({
	invoiceId: z.string().trim().min(1).max(64),
	prompt: z.string().trim().min(3).max(AI_DRAFT_MAX_PROMPT_CHARS),
});

export const handle = withRequestObservability(
	async (requestId: string, { request }: { request: Request }) => {
		const context = await getInvoiceUserContext(request);
		if (!context) {
			return Response.json(
				{ ok: false, error: "Authentication required." },
				{ status: 401 },
			);
		}

		let payload: z.infer<typeof bodySchema>;
		try {
			payload = bodySchema.parse(await request.json());
		} catch {
			return Response.json(
				{
					ok: false,
					code: AI_DRAFT_INVALID_CODE,
					error: "Describe what to draft, in a few words.",
				},
				{ status: 400 },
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

		// Opt-in is the workspace setting; default off, checked before anything.
		const enabled = await readAiDraftingOptIn(context.client, workspaceId);
		if (!enabled) {
			return Response.json(
				{
					ok: false,
					code: AI_DRAFT_DISABLED_CODE,
					error: AI_DRAFTING_DISABLED_MESSAGE,
				},
				{ status: 403 },
			);
		}

		// Plan capability (Pro), resolved from the workspace owner server-side.
		try {
			await requireAiDraftingCapability({
				client: context.client,
				userId: context.userId,
				workspaceId,
				requestId,
				resource: "ai_draft",
			});
		} catch (error) {
			if (error instanceof CapabilityRequiredError) {
				return Response.json(
					{ ok: false, code: error.code, error: error.reason },
					{ status: 403 },
				);
			}
			throw error;
		}

		// Distributed fixed-window limit per user and per workspace. A shared
		// store, not an isolate-local map (`AGENTS.md` §8).
		const limiter = serverScopedClient(context.client);
		const allowed = await consumeUserAndWorkspaceRateLimit(
			limiter,
			"ai-draft",
			context.userId,
			workspaceId,
			{
				userLimit: AI_DRAFT_USER_LIMIT,
				workspaceLimit: AI_DRAFT_WORKSPACE_LIMIT,
				windowSeconds: AI_DRAFT_WINDOW_SECONDS,
			},
		);
		if (!allowed) {
			return Response.json(
				{
					ok: false,
					code: "AI_DRAFTING_RATE_LIMITED",
					error: "Too many AI draft requests. Try again later.",
				},
				// The window length is the honest retry floor; the previous 600
				// did not match the 3600s window.
				{
					status: 429,
					headers: { "Retry-After": String(AI_DRAFT_WINDOW_SECONDS) },
				},
			);
		}

		const invoice = await getAuthenticatedInvoiceById(
			payload.invoiceId,
			context,
		);
		if (!invoice) {
			return Response.json(
				{ ok: false, error: "Invoice not found." },
				{ status: 404 },
			);
		}

		// Refuse any issued or non-draft document before any provider call.
		try {
			assertAiDraftable({
				issued: isInvoiceIssued(invoice),
				status: getDerivedInvoiceStatus(invoice),
			});
		} catch (error) {
			if (error instanceof AiDraftIssuedError) {
				return Response.json(
					{ ok: false, code: error.code, error: error.message },
					{ status: 409 },
				);
			}
			throw error;
		}

		const provider = resolveAiDraftProvider();
		if (!provider) {
			return Response.json(
				{
					ok: false,
					code: AI_DRAFT_UNAVAILABLE_CODE,
					error: "AI drafting is temporarily unavailable. Try again later.",
				},
				{ status: 503 },
			);
		}

		try {
			const result = await generateDraftSuggestions({
				context: {
					prompt: payload.prompt,
					currency: invoice.currency,
					customerName: invoice.customerName,
					documentType: invoice.documentType,
					existingLineItems: (invoice.lineItems ?? []).map((item) => ({
						name: item.name,
					})),
				},
				provider,
			});
			logServerEvent("info", "ai.draft_generated", {
				requestId,
				actor: context.userId,
				workspaceId,
				invoiceId: invoice.id,
				model: result.model,
				suggestions: result.suggestions.length,
				discarded: result.discarded,
				parseFailed: result.parseFailed,
			});
			return Response.json({
				ok: true,
				provider: result.provider,
				model: result.model,
				generatedAt: result.generatedAt,
				suggestions: result.suggestions,
			});
		} catch (error) {
			if (error instanceof AiDraftUnavailableError) {
				return Response.json(
					{ ok: false, code: error.code, error: error.message },
					{ status: 503 },
				);
			}
			throw error;
		}
	},
);

export const handlers = { POST: handle };

export const Route = createFileRoute("/api/ai/draft")({
	server: { handlers },
});
