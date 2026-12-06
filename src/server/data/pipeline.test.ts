import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * M6a — CRM pipeline (first slice): data layer + migration contract.
 *
 *   1. CRUD scoped to the caller's resolved active workspace.
 *   2. Tenancy: workspace B cannot read or write workspace A's board; a viewer
 *      cannot write even though they can read.
 *   3. Conversion reuses the existing draft/quote path (`autosaveDraft`): one
 *      pro-forma draft, no duplicate customer, no invoice on a non-won stage.
 *   4. Stage changes and conversions are audited.
 *   5. The migration is reversible, enables RLS and grows the audit taxonomy.
 */

// The audit transport is browser-only (relative fetch); a no-op spy lets the
// lifecycle mutations run under Node and still proves the audit entries.
const auditMock = vi.hoisted(() => ({
	recordInvoiceAudit: vi.fn(
		async (
			_client: unknown,
			_userId: string,
			_entry: {
				action?: string;
				resourceType?: string;
				before?: unknown;
				after?: unknown;
			},
		) => {},
	),
}));

vi.mock("#/server/data/audit-client", () => ({
	recordInvoiceAudit: auditMock.recordInvoiceAudit,
}));

import {
	archiveOpportunity,
	convertOpportunityToProforma,
	createOpportunity,
	getPipelineBoard,
	moveOpportunityStage,
	PIPELINE_BOARD_STAGE_LIMIT,
	updateOpportunity,
} from "./pipeline";
import { createFakeSupabase, type FakeTables } from "./testing/fake-db";
import type { Supabase } from "./workspaces";

const USER_A = "user-a";
const USER_B = "user-b";
const USER_V = "user-v"; // viewer in workspace A
const WS_A = "ws-a";
const WS_B = "ws-b";
const CLIENT_A = "client-a";
const CLIENT_B = "client-b";
const STAGE_LEAD = "stage-a-lead";
const STAGE_WON = "stage-a-won";
const STAGE_LOST = "stage-a-lost";
const STAGE_B_LEAD = "stage-b-lead";
const OPP_A = "opp-a";
const OPP_B = "opp-b";

function workspaceRow(id: string, ownerId: string, baseCurrency: string) {
	return {
		id,
		name: id === WS_A ? "Alpha" : "Beta",
		legal_name: id === WS_A ? "Alpha Ltd" : "Beta Ltd",
		email: "owner@example.test",
		phone: "08010000000",
		address: "1 Test Street",
		address_street: "1 Test Street",
		address_lga: "Ikeja",
		address_state: "Lagos",
		website: "",
		tax_id: "TIN-00000000",
		rc_number: "RC-0000000",
		country_code: "NG",
		owner_id: ownerId,
		base_currency: baseCurrency,
		default_payment_terms_days: 14,
		default_payment_link: null,
		logo_url: null,
		payment_details: null,
		seller_tax_status: "vat_registered",
		tax_rule_set_version: "ng-2026-q1",
		invoice_number_mode: "prefix",
		invoice_number_prefix: "INV",
		next_invoice_sequence: 1,
		reminders_enabled: true,
		reminder_signature: "Invoicly Finance Team",
	};
}

function clientRow(id: string, workspaceId: string, ownerId: string) {
	return {
		id,
		workspace_id: workspaceId,
		owner_id: ownerId,
		name: id === CLIENT_A ? "Acme Nigeria" : "Beta Buyer",
		company: null,
		email: `${id}@example.test`,
		phone: null,
		website: null,
		billing_address: "1 Buyer Street",
		tax_id: null,
		buyer_type: "b2b",
		buyer_profile_status: "complete",
		buyer_profile_issues: [],
		currency: "NGN",
		payment_terms: "Net 14",
		internal_notes: null,
		contact: {},
		favorite: false,
		status: "active",
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-01T00:00:00.000Z",
	};
}

function stageRow(
	id: string,
	workspaceId: string,
	name: string,
	sortOrder: number,
	kind: string,
) {
	return {
		id,
		workspace_id: workspaceId,
		name,
		sort_order: sortOrder,
		kind,
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-01T00:00:00.000Z",
	};
}

function opportunityRow(
	id: string,
	workspaceId: string,
	ownerId: string,
	clientId: string,
	stageId: string,
	overrides: Record<string, unknown> = {},
) {
	return {
		id,
		workspace_id: workspaceId,
		owner_id: ownerId,
		client_id: clientId,
		stage_id: stageId,
		title: "Website redesign",
		value: 250000,
		currency: "NGN",
		notes: null,
		converted_invoice_id: null,
		converted_at: null,
		archived_at: null,
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

function seed(): FakeTables {
	return {
		workspaces: [
			workspaceRow(WS_A, USER_A, "NGN"),
			workspaceRow(WS_B, USER_B, "USD"),
		],
		active_workspaces: [
			{ user_id: USER_A, workspace_id: WS_A },
			{ user_id: USER_B, workspace_id: WS_B },
			{ user_id: USER_V, workspace_id: WS_A },
		],
		workspace_members: [
			{ workspace_id: WS_A, user_id: USER_A, role: "owner" },
			{ workspace_id: WS_A, user_id: USER_V, role: "viewer" },
			{ workspace_id: WS_B, user_id: USER_B, role: "owner" },
		],
		clients: [
			clientRow(CLIENT_A, WS_A, USER_A),
			clientRow(CLIENT_B, WS_B, USER_B),
		],
		pipeline_stages: [
			stageRow(STAGE_LEAD, WS_A, "Lead", 10, "open"),
			stageRow(STAGE_WON, WS_A, "Won", 40, "won"),
			stageRow(STAGE_LOST, WS_A, "Lost", 50, "lost"),
			stageRow(STAGE_B_LEAD, WS_B, "Lead", 10, "open"),
		],
		opportunities: [
			opportunityRow(OPP_A, WS_A, USER_A, CLIENT_A, STAGE_LEAD),
			opportunityRow(OPP_B, WS_B, USER_B, CLIENT_B, STAGE_B_LEAD),
		],
		invoices: [],
	};
}

let tables: FakeTables;
let client: Supabase;

beforeEach(() => {
	tables = seed();
	client = createFakeSupabase(tables).client;
	auditMock.recordInvoiceAudit.mockClear();
});

function opportunity(id: string) {
	return (
		tables.opportunities as Array<Record<string, unknown>> | undefined
	)?.find((row) => row.id === id);
}

function invoices() {
	return (tables.invoices ?? []) as Array<Record<string, unknown>>;
}

function auditCalls(action: string) {
	return auditMock.recordInvoiceAudit.mock.calls.filter(
		(call) => call[2]?.action === action,
	);
}

describe("pipeline board", () => {
	it("returns the caller's stages ordered and only their opportunities", async () => {
		const board = await getPipelineBoard(client, USER_A);
		expect(board.stages.map((stage) => stage.name)).toEqual([
			"Lead",
			"Won",
			"Lost",
		]);
		expect(board.opportunities.map((entry) => entry.id)).toEqual([OPP_A]);
		expect(board.opportunities[0]).toMatchObject({
			clientId: CLIENT_A,
			stageId: STAGE_LEAD,
			value: 250000,
		});
	});

	it("never shows another workspace's board", async () => {
		const board = await getPipelineBoard(client, USER_B);
		expect(board.stages.map((stage) => stage.id)).toEqual([STAGE_B_LEAD]);
		expect(board.opportunities.map((entry) => entry.id)).toEqual([OPP_B]);
	});

	it("hides archived opportunities", async () => {
		await archiveOpportunity(client, USER_A, OPP_A);
		const board = await getPipelineBoard(client, USER_A);
		expect(board.opportunities).toEqual([]);
	});

	it("lets a viewer read but never write", async () => {
		const board = await getPipelineBoard(client, USER_V);
		expect(board.opportunities.map((entry) => entry.id)).toEqual([OPP_A]);
		await expect(
			createOpportunity(client, USER_V, {
				clientId: CLIENT_A,
				title: "Blocked",
			}),
		).rejects.toThrow("permission");
		await expect(
			moveOpportunityStage(client, USER_V, OPP_A, STAGE_WON),
		).rejects.toThrow("permission");
	});

	it("caps each stage column newest-first and does not starve a small stage (M-4)", async () => {
		const limit = PIPELINE_BOARD_STAGE_LIMIT;
		const overflow = Array.from({ length: limit + 5 }, (_, index) =>
			opportunityRow(
				`opp-bulk-${String(index).padStart(3, "0")}`,
				WS_A,
				USER_A,
				CLIENT_A,
				STAGE_LEAD,
				{
					// Ascending updated_at: the highest index is the newest.
					updated_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
				},
			),
		);
		tables.opportunities = [
			...overflow,
			opportunityRow(OPP_A, WS_A, USER_A, CLIENT_A, STAGE_WON, {
				updated_at: "2020-01-01T00:00:00.000Z",
			}),
		];

		const board = await getPipelineBoard(client, USER_A);

		const lead = board.opportunities.filter(
			(entry) => entry.stageId === STAGE_LEAD,
		);
		const won = board.opportunities.filter(
			(entry) => entry.stageId === STAGE_WON,
		);
		expect(lead).toHaveLength(limit);
		// Each stage is bounded independently, so the large Lead column does not
		// crowd out the small Won column.
		expect(won.map((entry) => entry.id)).toEqual([OPP_A]);
		// Newest first within the column.
		expect(lead[0]?.updatedAt).toBeGreaterThan(lead[1]?.updatedAt ?? 0);
		expect(lead[0]?.id).toBe(`opp-bulk-${String(limit + 4).padStart(3, "0")}`);
	});
});

describe("opportunity CRUD", () => {
	it("creates an opportunity linked to an existing client on the first open stage", async () => {
		const id = await createOpportunity(client, USER_A, {
			clientId: CLIENT_A,
			title: "New project",
			value: 1234.567,
			notes: "Referral",
		});
		expect(opportunity(id)).toMatchObject({
			workspace_id: WS_A,
			owner_id: USER_A,
			client_id: CLIENT_A,
			stage_id: STAGE_LEAD,
			title: "New project",
			value: 1234.57,
			currency: "NGN",
			notes: "Referral",
		});
		expect(auditCalls("opportunity.create")).toHaveLength(1);
		expect(auditCalls("opportunity.create")[0][2].resourceType).toBe(
			"opportunity",
		);
	});

	it("rejects a short title, a negative value and a foreign client", async () => {
		await expect(
			createOpportunity(client, USER_A, { clientId: CLIENT_A, title: "x" }),
		).rejects.toThrow("at least 2 characters");
		await expect(
			createOpportunity(client, USER_A, {
				clientId: CLIENT_A,
				title: "Valid",
				value: -1,
			}),
		).rejects.toThrow("negative");
		await expect(
			createOpportunity(client, USER_A, {
				clientId: CLIENT_B,
				title: "Cross tenant",
			}),
		).rejects.toThrow("Client not found.");
	});

	it("updates fields in place and audits the change", async () => {
		await updateOpportunity(client, USER_A, OPP_A, {
			title: "Renamed",
			value: 10,
		});
		expect(opportunity(OPP_A)).toMatchObject({ title: "Renamed", value: 10 });
		expect(auditCalls("opportunity.update")).toHaveLength(1);
	});

	it("archives instead of deleting", async () => {
		await archiveOpportunity(client, USER_A, OPP_A);
		expect(opportunity(OPP_A)?.archived_at).toEqual(expect.any(String));
		expect(auditCalls("opportunity.archive")).toHaveLength(1);
	});
});

describe("stage moves", () => {
	it("moves an opportunity and audits before/after without rewriting history", async () => {
		await moveOpportunityStage(client, USER_A, OPP_A, STAGE_WON);
		expect(opportunity(OPP_A)?.stage_id).toBe(STAGE_WON);
		const call = auditCalls("opportunity.stage_change")[0][2] as {
			before?: { stageId?: string };
			after?: { stageId?: string };
		};
		expect(call.before).toEqual({ stageId: STAGE_LEAD });
		expect(call.after).toEqual({ stageId: STAGE_WON });
	});

	it("treats a repeat move as an idempotent no-op with no audit noise", async () => {
		await moveOpportunityStage(client, USER_A, OPP_A, STAGE_LEAD);
		expect(opportunity(OPP_A)?.stage_id).toBe(STAGE_LEAD);
		expect(auditCalls("opportunity.stage_change")).toHaveLength(0);
	});

	it("refuses a foreign stage and a foreign opportunity", async () => {
		await expect(
			moveOpportunityStage(client, USER_A, OPP_A, STAGE_B_LEAD),
		).rejects.toThrow("Pipeline stage not found.");
		await expect(
			moveOpportunityStage(client, USER_B, OPP_A, STAGE_B_LEAD),
		).rejects.toThrow("Opportunity not found.");
		expect(opportunity(OPP_A)?.stage_id).toBe(STAGE_LEAD);
	});
});

describe("conversion to a pro-forma quote", () => {
	it("refuses to convert an opportunity that is not won", async () => {
		await expect(
			convertOpportunityToProforma(client, USER_A, OPP_A),
		).rejects.toThrow("Only a won opportunity");
		expect(invoices()).toHaveLength(0);
	});

	it("creates one pro-forma draft through the existing path without duplicating the client", async () => {
		const clientsBefore = (tables.clients ?? []).length;
		await moveOpportunityStage(client, USER_A, OPP_A, STAGE_WON);
		const result = await convertOpportunityToProforma(client, USER_A, OPP_A);

		expect(result.created).toBe(true);
		expect(invoices()).toHaveLength(1);
		const invoice = invoices()[0];
		expect(invoice).toMatchObject({
			workspace_id: WS_A,
			document_type: "proforma",
			customer_id: CLIENT_A,
			customer_name: "Acme Nigeria",
			status: "draft",
		});
		expect(invoice.delivered_at ?? null).toBeNull();
		expect((tables.clients ?? []).length).toBe(clientsBefore);

		expect(opportunity(OPP_A)).toMatchObject({
			converted_invoice_id: result.id,
		});
		expect(opportunity(OPP_A)?.converted_at).toEqual(expect.any(String));
		expect(auditCalls("opportunity.convert")).toHaveLength(1);
	});

	it("is idempotent: a repeat conversion returns the first invoice", async () => {
		await moveOpportunityStage(client, USER_A, OPP_A, STAGE_WON);
		const first = await convertOpportunityToProforma(client, USER_A, OPP_A);
		const second = await convertOpportunityToProforma(client, USER_A, OPP_A);
		expect(second).toEqual({ id: first.id, created: false });
		expect(invoices()).toHaveLength(1);
	});

	it("cannot convert another workspace's opportunity", async () => {
		await expect(
			convertOpportunityToProforma(client, USER_B, OPP_A),
		).rejects.toThrow("Opportunity not found.");
		expect(invoices()).toHaveLength(0);
	});
});

describe("pipeline migration contract", () => {
	const sql = readFileSync(
		fileURLToPath(
			new URL(
				"../../../supabase/migrations/20261204000005_pipeline.sql",
				import.meta.url,
			),
		),
		"utf8",
	);
	const downIndex = sql.indexOf("-- down (reversible)");
	const upSql = downIndex === -1 ? sql : sql.slice(0, downIndex);
	const downSql = downIndex === -1 ? "" : sql.slice(downIndex);

	it("creates both workspace-owned tables", () => {
		expect(upSql).toMatch(/create table public\.pipeline_stages/);
		expect(upSql).toMatch(/create table public\.opportunities/);
		expect(upSql).toMatch(
			/workspace_id uuid not null references public\.workspaces \(id\) on delete cascade/,
		);
		expect(upSql).toMatch(
			/references public\.clients \(id\) on delete cascade/,
		);
		expect(upSql).toMatch(
			/references public\.pipeline_stages \(id\) on delete restrict/,
		);
	});

	it("enables RLS with select/insert/update policies and no delete policy", () => {
		expect(upSql).toMatch(
			/alter table public\.pipeline_stages enable row level security/,
		);
		expect(upSql).toMatch(
			/alter table public\.opportunities enable row level security/,
		);
		expect(upSql).toMatch(/create policy pipeline_stages_select/);
		expect(upSql).toMatch(/create policy pipeline_stages_insert/);
		expect(upSql).toMatch(/create policy opportunities_select/);
		expect(upSql).toMatch(/create policy opportunities_insert/);
		expect(upSql).not.toMatch(/create policy \w*_delete/);
		expect(downSql).not.toMatch(/for delete/);
	});

	it("pins the client and stage to the same workspace on write", () => {
		expect(upSql).toMatch(
			/from public\.clients c\s+where c\.id = public\.opportunities\.client_id\s+and c\.workspace_id = public\.opportunities\.workspace_id/,
		);
		expect(upSql).toMatch(
			/from public\.pipeline_stages s\s+where s\.id = public\.opportunities\.stage_id\s+and s\.workspace_id = public\.opportunities\.workspace_id/,
		);
	});

	it("grows the audit taxonomy with every pipeline action and is reversible", () => {
		for (const action of [
			"opportunity.create",
			"opportunity.update",
			"opportunity.stage_change",
			"opportunity.archive",
			"opportunity.convert",
		]) {
			expect(upSql).toContain(`'${action}'`);
		}
		expect(downIndex).toBeGreaterThan(-1);
		expect(downSql).toMatch(/drop table if exists public\.opportunities/);
		expect(downSql).toMatch(/drop table if exists public\.pipeline_stages/);
		expect(downSql).toMatch(
			/drop trigger if exists seed_workspace_pipeline_stages/,
		);
		expect(downSql).toMatch(
			/alter table public\.invoice_audit_log add constraint invoice_audit_log_action_check/,
		);
	});
});
