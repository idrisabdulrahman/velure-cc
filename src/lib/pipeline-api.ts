import type {
	OpportunityConversion,
	OpportunityInput,
	OpportunityUpdateInput,
	PipelineBoard,
} from "#/server/data/pipeline";

/**
 * G2 — the browser client for the CRM pipeline.
 *
 * The board no longer touches `#/server/data/pipeline` directly (that kept the
 * query surface in the bundle and made `crm` unenforceable). Every read and
 * write goes through the server routes, which check the workspace **owner's**
 * `crm` entitlement. The board only decides what to render; the server is the
 * boundary.
 *
 * A `403 CAPABILITY_REQUIRED` (or any other failure) rejects with the server's
 * message so the UI can show it, but the server has already refused the work.
 */

type ErrorPayload = { ok?: unknown; error?: unknown };

async function parse<T>(response: Response, fallback: string): Promise<T> {
	const payload = (await response.json().catch(() => null)) as
		| (ErrorPayload & Record<string, unknown>)
		| null;
	if (!response.ok || payload?.ok !== true) {
		const message =
			typeof payload?.error === "string" ? payload.error : fallback;
		throw new Error(message);
	}
	return payload as unknown as T;
}

export async function fetchPipelineBoard(): Promise<PipelineBoard> {
	const response = await fetch("/api/pipeline/board", {
		credentials: "include",
	});
	const payload = await parse<{ board: PipelineBoard }>(
		response,
		"Could not load the pipeline.",
	);
	return payload.board;
}

export async function createOpportunity(
	input: OpportunityInput,
): Promise<string> {
	const response = await fetch("/api/pipeline/opportunities", {
		method: "POST",
		headers: { "content-type": "application/json" },
		credentials: "include",
		body: JSON.stringify({ action: "create", ...input }),
	});
	const payload = await parse<{ id: string }>(
		response,
		"Could not add the opportunity.",
	);
	return payload.id;
}

export async function updateOpportunity(
	id: string,
	input: OpportunityUpdateInput,
): Promise<string> {
	const response = await fetch("/api/pipeline/opportunities", {
		method: "POST",
		headers: { "content-type": "application/json" },
		credentials: "include",
		body: JSON.stringify({ action: "update", id, ...input }),
	});
	const payload = await parse<{ id: string }>(
		response,
		"Could not update the opportunity.",
	);
	return payload.id;
}

export async function moveOpportunityStage(
	id: string,
	stageId: string,
): Promise<string> {
	const response = await fetch("/api/pipeline/opportunities", {
		method: "POST",
		headers: { "content-type": "application/json" },
		credentials: "include",
		body: JSON.stringify({ action: "move", id, stageId }),
	});
	const payload = await parse<{ id: string }>(
		response,
		"Could not move the opportunity.",
	);
	return payload.id;
}

export async function archiveOpportunity(id: string): Promise<string> {
	const response = await fetch("/api/pipeline/opportunities", {
		method: "POST",
		headers: { "content-type": "application/json" },
		credentials: "include",
		body: JSON.stringify({ action: "archive", id }),
	});
	const payload = await parse<{ id: string }>(
		response,
		"Could not archive the opportunity.",
	);
	return payload.id;
}

export async function convertOpportunityToProforma(
	id: string,
): Promise<OpportunityConversion> {
	const response = await fetch("/api/pipeline/opportunities", {
		method: "POST",
		headers: { "content-type": "application/json" },
		credentials: "include",
		body: JSON.stringify({ action: "convert", id }),
	});
	return parse<OpportunityConversion>(
		response,
		"Could not convert the opportunity.",
	);
}
