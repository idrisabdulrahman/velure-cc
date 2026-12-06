import type { Database } from "#/types/database.types";
import { recordInvoiceAudit } from "./audit-client";
import { autosaveDraft } from "./invoices";
import { NIGERIA_FOREIGN_CURRENCY_WARNING } from "./nigeria";
import { roundMoney } from "./payments";
import {
	resolveActiveWorkspaceId,
	type Supabase,
	type WorkspaceRole,
} from "./workspaces";

/**
 * M6a — CRM pipeline, first slice.
 *
 * Tenancy (AGENTS.md §8, defense in depth): every query carries the caller's
 * resolved active `workspace_id`, and writes additionally gate on the caller's
 * membership role (owner|member) so a viewer cannot change a board even if RLS
 * were bypassed. The RLS policies in `20261204000005_pipeline.sql` are the
 * database backstop.
 *
 * No duplicate customer record: an opportunity references an existing
 * `clients.id`. Conversion to a pro-forma reuses the EXISTING quote path
 * (`autosaveDraft` with `document_type = 'proforma'`); it invents no money path,
 * changes no money math, and sends no email. Contacts, an activity timeline and
 * outbound sequences are deliberately deferred (D7 staging).
 */

export type PipelineStageKind = "open" | "won" | "lost";

export type PipelineStageRecord = {
	id: string;
	workspaceId: string;
	name: string;
	sortOrder: number;
	kind: PipelineStageKind;
};

export type OpportunityRecord = {
	id: string;
	workspaceId: string;
	clientId: string;
	stageId: string;
	title: string;
	/** Expected deal value in major units; display only, never an invoice figure. */
	value: number | null;
	currency: string;
	notes: string | null;
	convertedInvoiceId: string | null;
	convertedAt: number | null;
	createdAt: number | null;
	updatedAt: number | null;
};

export type OpportunityInput = {
	clientId: string;
	stageId?: string;
	title: string;
	value?: number | null;
	currency?: string;
	notes?: string;
};

export type OpportunityUpdateInput = {
	title?: string;
	value?: number | null;
	currency?: string;
	notes?: string;
};

export type PipelineBoard = {
	stages: PipelineStageRecord[];
	opportunities: OpportunityRecord[];
};

/** Result of a conversion attempt; `created` is false for a repeat call. */
export type OpportunityConversion = { id: string; created: boolean };

type PipelineStageRow = Database["public"]["Tables"]["pipeline_stages"]["Row"];
type OpportunityRow = Database["public"]["Tables"]["opportunities"]["Row"];

const STAGE_COLUMNS = "id, workspace_id, name, sort_order, kind";
const OPPORTUNITY_COLUMNS =
	"id, workspace_id, client_id, stage_id, title, value, currency, notes, converted_invoice_id, converted_at, created_at, updated_at";

function epoch(value: string | null): number | null {
	if (!value) return null;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : null;
}

function toStageRecord(row: PipelineStageRow): PipelineStageRecord {
	return {
		id: row.id,
		workspaceId: row.workspace_id,
		name: row.name,
		sortOrder: row.sort_order,
		kind: (row.kind === "won" || row.kind === "lost"
			? row.kind
			: "open") as PipelineStageKind,
	};
}

function toOpportunityRecord(row: OpportunityRow): OpportunityRecord {
	return {
		id: row.id,
		workspaceId: row.workspace_id,
		clientId: row.client_id,
		stageId: row.stage_id,
		title: row.title,
		value: row.value === null ? null : Number(row.value),
		currency: row.currency,
		notes: row.notes ?? null,
		convertedInvoiceId: row.converted_invoice_id ?? null,
		convertedAt: epoch(row.converted_at),
		createdAt: epoch(row.created_at),
		updatedAt: epoch(row.updated_at),
	};
}

const normalize = (value?: string) => {
	const trimmed = value?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : undefined;
};

function normalizeTitle(value: string): string {
	const title = value.trim();
	if (title.length < 2) {
		throw new Error("Opportunity title must be at least 2 characters long.");
	}
	return title;
}

function normalizeValue(value: number | null | undefined): number | null {
	if (value === null || value === undefined) return null;
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new Error("Opportunity value must be a number.");
	}
	const rounded = roundMoney(value);
	if (rounded < 0) {
		throw new Error("Opportunity value cannot be negative.");
	}
	return rounded;
}

function normalizeCurrency(value?: string): string | undefined {
	return normalize(value)?.toUpperCase();
}

function isoDay(date: Date): string {
	return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
	const next = new Date(date.getTime());
	next.setUTCDate(next.getUTCDate() + days);
	return next;
}

/**
 * Resolve the caller's active workspace and confirm they may write to it. The
 * role read is the app-layer gate (the no-RLS test fake has no policies); RLS
 * refuses a viewer too. Mirrors `expenses.resolveWritableWorkspace`.
 */
async function resolveWritableWorkspace(
	client: Supabase,
	userId: string,
): Promise<string> {
	const workspaceId = await resolveActiveWorkspaceId(client, userId);
	if (!workspaceId) throw new Error("No active workspace.");

	const { data, error } = await client
		.from("workspace_members")
		.select("role")
		.eq("user_id", userId)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (error) throw error;

	const role = (data?.role ?? null) as WorkspaceRole | null;
	if (role !== "owner" && role !== "member") {
		throw new Error("You do not have permission to change the pipeline.");
	}
	return workspaceId;
}

async function resolveWorkspaceBillingDefaults(
	client: Supabase,
	workspaceId: string,
): Promise<{ currency: string; paymentTermsDays: number }> {
	const { data, error } = await client
		.from("workspaces")
		.select("base_currency, default_payment_terms_days")
		.eq("id", workspaceId)
		.maybeSingle();
	if (error) throw error;
	return {
		currency: data?.base_currency?.trim().toUpperCase() || "NGN",
		paymentTermsDays: data?.default_payment_terms_days ?? 14,
	};
}

async function loadOpportunity(
	client: Supabase,
	workspaceId: string,
	opportunityId: string,
): Promise<OpportunityRow> {
	const { data, error } = await client
		.from("opportunities")
		.select(OPPORTUNITY_COLUMNS)
		.eq("id", opportunityId)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	// 22P02 = invalid input syntax (a crafted non-uuid id). Report the same
	// not-found the scoped read returns instead of leaking a raw Postgres error.
	if (error) {
		if (error.code === "22P02") throw new Error("Opportunity not found.");
		throw error;
	}
	if (!data) throw new Error("Opportunity not found.");
	return data as OpportunityRow;
}

async function assertStageInWorkspace(
	client: Supabase,
	workspaceId: string,
	stageId: string,
): Promise<string> {
	const { data, error } = await client
		.from("pipeline_stages")
		.select("id")
		.eq("id", stageId)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (error) {
		if (error.code === "22P02") throw new Error("Pipeline stage not found.");
		throw error;
	}
	if (!data) throw new Error("Pipeline stage not found.");
	return data.id;
}

async function assertClientInWorkspace(
	client: Supabase,
	workspaceId: string,
	clientId: string,
): Promise<string> {
	const { data, error } = await client
		.from("clients")
		.select("id")
		.eq("id", clientId)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (error) {
		if (error.code === "22P02") throw new Error("Client not found.");
		throw error;
	}
	if (!data) throw new Error("Client not found.");
	return data.id;
}

/** The first open stage by sort order; the default landing column. */
async function defaultStageId(
	client: Supabase,
	workspaceId: string,
): Promise<string> {
	const { data, error } = await client
		.from("pipeline_stages")
		.select("id")
		.eq("workspace_id", workspaceId)
		.order("sort_order", { ascending: true })
		.limit(1)
		.maybeSingle();
	if (error) throw error;
	if (!data) throw new Error("This workspace has no pipeline stages.");
	return data.id;
}

/**
 * M-4: the per-stage cap on the board. Each column is bounded newest-first so
 * a workspace cannot make the board payload grow without limit. A board with
 * many stages issues one bounded query per stage (a handful in practice).
 */
export const PIPELINE_BOARD_STAGE_LIMIT = 200;

/**
 * The board: the stage set plus each non-archived opportunity column, both
 * scoped to the caller's active workspace and capped per stage (M-4). One read
 * for the stages, then one bounded read per stage; the client names come from
 * the clients list the dashboard layout already caches.
 */
export async function getPipelineBoard(
	client: Supabase,
	userId: string,
): Promise<PipelineBoard> {
	const workspaceId = await resolveActiveWorkspaceId(client, userId);
	if (!workspaceId) return { stages: [], opportunities: [] };

	const stageResult = await client
		.from("pipeline_stages")
		.select(STAGE_COLUMNS)
		.eq("workspace_id", workspaceId)
		.order("sort_order", { ascending: true });
	if (stageResult.error) throw stageResult.error;
	const stages = (stageResult.data ?? []) as PipelineStageRow[];

	const opportunityResults = await Promise.all(
		stages.map((stage) =>
			client
				.from("opportunities")
				.select(OPPORTUNITY_COLUMNS)
				.eq("workspace_id", workspaceId)
				.eq("stage_id", stage.id)
				.is("archived_at", null)
				.order("updated_at", { ascending: false })
				.order("id", { ascending: true })
				.limit(PIPELINE_BOARD_STAGE_LIMIT),
		),
	);
	for (const result of opportunityResults) {
		if (result.error) throw result.error;
	}
	const opportunities = opportunityResults.flatMap(
		(result) => (result.data ?? []) as OpportunityRow[],
	);

	return {
		stages: stages.map(toStageRecord),
		opportunities: opportunities.map(toOpportunityRecord),
	};
}

/** Create an opportunity linked to an existing client. Returns the new id. */
export async function createOpportunity(
	client: Supabase,
	userId: string,
	input: OpportunityInput,
): Promise<string> {
	const workspaceId = await resolveWritableWorkspace(client, userId);
	const title = normalizeTitle(input.title);
	const value = normalizeValue(input.value);
	const clientId = await assertClientInWorkspace(
		client,
		workspaceId,
		input.clientId,
	);
	const stageId = input.stageId
		? await assertStageInWorkspace(client, workspaceId, input.stageId)
		: await defaultStageId(client, workspaceId);
	const currency =
		normalizeCurrency(input.currency) ??
		(await resolveWorkspaceBillingDefaults(client, workspaceId)).currency;

	const { data, error } = await client
		.from("opportunities")
		.insert({
			workspace_id: workspaceId,
			owner_id: userId,
			client_id: clientId,
			stage_id: stageId,
			title,
			value,
			currency,
			notes: normalize(input.notes) ?? null,
		})
		.select("id")
		.single();
	if (error) throw error;

	await recordInvoiceAudit(client, userId, {
		action: "opportunity.create",
		resourceType: "opportunity",
		resourceId: data.id,
		before: null,
		after: { title, clientId, stageId, value, currency },
		message: "Created a pipeline opportunity.",
	});
	return data.id;
}

/** Edit an opportunity's own fields (not its stage; see `moveOpportunityStage`). */
export async function updateOpportunity(
	client: Supabase,
	userId: string,
	opportunityId: string,
	input: OpportunityUpdateInput,
): Promise<string> {
	const workspaceId = await resolveWritableWorkspace(client, userId);
	const current = await loadOpportunity(client, workspaceId, opportunityId);

	const patch: Database["public"]["Tables"]["opportunities"]["Update"] = {
		updated_at: new Date().toISOString(),
	};
	if (input.title !== undefined) patch.title = normalizeTitle(input.title);
	if (input.value !== undefined) patch.value = normalizeValue(input.value);
	if (input.currency !== undefined) {
		patch.currency = normalizeCurrency(input.currency) ?? current.currency;
	}
	if (input.notes !== undefined) patch.notes = normalize(input.notes) ?? null;

	const { error } = await client
		.from("opportunities")
		.update(patch)
		.eq("id", opportunityId)
		.eq("workspace_id", workspaceId);
	if (error) throw error;

	await recordInvoiceAudit(client, userId, {
		action: "opportunity.update",
		resourceType: "opportunity",
		resourceId: opportunityId,
		before: {
			title: current.title,
			value: current.value,
			currency: current.currency,
			notes: current.notes,
		},
		after: patch,
		message: "Updated a pipeline opportunity.",
	});
	return opportunityId;
}

/** Move an opportunity to another stage in the same workspace. */
export async function moveOpportunityStage(
	client: Supabase,
	userId: string,
	opportunityId: string,
	stageId: string,
): Promise<string> {
	const workspaceId = await resolveWritableWorkspace(client, userId);
	const current = await loadOpportunity(client, workspaceId, opportunityId);
	const targetStageId = await assertStageInWorkspace(
		client,
		workspaceId,
		stageId,
	);
	// A repeat move (double-click) is an idempotent no-op: no write, no audit.
	if (current.stage_id === targetStageId) return opportunityId;

	const now = new Date().toISOString();
	const { error } = await client
		.from("opportunities")
		.update({ stage_id: targetStageId, updated_at: now })
		.eq("id", opportunityId)
		.eq("workspace_id", workspaceId);
	if (error) throw error;

	await recordInvoiceAudit(client, userId, {
		action: "opportunity.stage_change",
		resourceType: "opportunity",
		resourceId: opportunityId,
		before: { stageId: current.stage_id },
		after: { stageId: targetStageId },
		message: "Moved a pipeline opportunity to another stage.",
	});
	return opportunityId;
}

/** Archive (soft-delete) an opportunity; the row is kept, the board hides it. */
export async function archiveOpportunity(
	client: Supabase,
	userId: string,
	opportunityId: string,
): Promise<string> {
	const workspaceId = await resolveWritableWorkspace(client, userId);
	await loadOpportunity(client, workspaceId, opportunityId);

	const now = new Date().toISOString();
	const { error } = await client
		.from("opportunities")
		.update({ archived_at: now, updated_at: now })
		.eq("id", opportunityId)
		.eq("workspace_id", workspaceId);
	if (error) throw error;

	await recordInvoiceAudit(client, userId, {
		action: "opportunity.archive",
		resourceType: "opportunity",
		resourceId: opportunityId,
		before: { archivedAt: null },
		after: { archivedAt: now },
		message: "Archived a pipeline opportunity.",
	});
	return opportunityId;
}

/**
 * Convert a WON opportunity into a pro-forma quote through the existing draft
 * path. No duplicate customer is created (the pro-forma points at the same
 * `clients.id`), no money math is added, and no email is sent. A repeat call
 * returns the invoice already linked by the first.
 */
export async function convertOpportunityToProforma(
	client: Supabase,
	userId: string,
	opportunityId: string,
): Promise<OpportunityConversion> {
	const workspaceId = await resolveWritableWorkspace(client, userId);
	const opportunity = await loadOpportunity(client, workspaceId, opportunityId);
	if (opportunity.converted_invoice_id) {
		return { id: opportunity.converted_invoice_id, created: false };
	}

	const { data: stage, error: stageError } = await client
		.from("pipeline_stages")
		.select("kind")
		.eq("id", opportunity.stage_id)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (stageError) throw stageError;
	if (stage?.kind !== "won") {
		throw new Error("Only a won opportunity can be converted to an invoice.");
	}

	const { data: customer, error: customerError } = await client
		.from("clients")
		.select("id, name, currency")
		.eq("id", opportunity.client_id)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (customerError) throw customerError;
	if (!customer) throw new Error("Customer not found.");

	const { currency, paymentTermsDays } = await resolveWorkspaceBillingDefaults(
		client,
		workspaceId,
	);
	const invoiceCurrency = normalizeCurrency(opportunity.currency) ?? currency;
	const now = new Date();
	const total = opportunity.value ?? 0;

	const invoice = await autosaveDraft(client, userId, {
		token: "",
		documentType: "proforma",
		invoiceNumber: "",
		customerId: customer.id,
		customerName: customer.name,
		currency: invoiceCurrency,
		issueDate: isoDay(now),
		dueDate: isoDay(addDays(now, paymentTermsDays)),
		// One line from the expected value; the operator refines it in the
		// existing invoice editor. No money math is introduced here.
		lineItems: [
			{
				id: crypto.randomUUID(),
				name: opportunity.title,
				quantity: 1,
				price: total,
			},
		],
		internalNotes: `Created from pipeline opportunity ${opportunity.id}.`,
		compliance:
			invoiceCurrency !== "NGN"
				? {
						currency: invoiceCurrency,
						regulatoryNotice: NIGERIA_FOREIGN_CURRENCY_WARNING,
					}
				: undefined,
	});

	const linkedAt = new Date().toISOString();
	// Conditional link: a repeat/racing conversion cannot repoint the row.
	const { data: linked, error: linkError } = await client
		.from("opportunities")
		.update({
			converted_invoice_id: invoice.id,
			converted_at: linkedAt,
			updated_at: linkedAt,
		})
		.eq("id", opportunityId)
		.eq("workspace_id", workspaceId)
		.is("converted_invoice_id", null)
		.select("id")
		.maybeSingle();
	if (linkError) throw linkError;
	if (!linked) {
		const latest = await loadOpportunity(client, workspaceId, opportunityId);
		return { id: latest.converted_invoice_id ?? invoice.id, created: false };
	}

	await recordInvoiceAudit(client, userId, {
		action: "opportunity.convert",
		resourceType: "opportunity",
		resourceId: opportunityId,
		before: null,
		after: { invoiceId: invoice.id, documentType: "proforma" },
		message: "Converted a won opportunity to a pro-forma quote.",
	});
	return { id: invoice.id, created: true };
}
