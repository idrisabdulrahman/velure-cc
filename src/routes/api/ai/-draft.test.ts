import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * M5 — POST /api/ai/draft, with a MOCKED provider (no live AI, no network).
 *
 * The invoice is read through the REAL data-layer getter over the in-memory
 * Supabase double, so the draft/issued boundary is observed on the stored row.
 * Only identity bootstrap and the provider are stubbed.
 */

const harness = vi.hoisted(() => ({
	userId: "user-a",
	client: null as unknown,
	generate: vi.fn(async (_input: { system: string; user: string }) =>
		JSON.stringify({
			lineItems: [
				{ name: "Consulting", quantity: 2, price: 50000, unit: "hour" },
			],
		}),
	),
}));

vi.mock("#/server/invoice-repository", async () => {
	const { getById } = await import("#/server/data/invoices");
	return {
		getInvoiceUserContext: vi.fn(async () => ({
			client: harness.client,
			userId: harness.userId,
		})),
		getAuthenticatedInvoiceById: vi.fn(
			async (
				id: string,
				context: { client: Parameters<typeof getById>[0]; userId: string },
			) => getById(context.client, context.userId, id),
		),
	};
});

vi.mock("#/server/ai/drafting", async (importOriginal) => {
	const actual = await importOriginal<typeof import("#/server/ai/drafting")>();
	return {
		...actual,
		resolveAiDraftProvider: () => ({
			provider: "mock",
			model: "mock-model",
			generate: harness.generate,
		}),
	};
});

import {
	createFakeSupabase,
	type FakeTables,
} from "#/server/data/testing/fake-db";
import { handle } from "./draft";

const USER_A = "user-a";
const WS_A = "ws-a";

function ownerEntitlement(
	overrides: Record<string, unknown> = {},
): Record<string, unknown> {
	return {
		owner_id: USER_A,
		status: "active",
		plan: "pro",
		trial_started_at: null,
		trial_ends_at: null,
		paid_until: "2099-01-01T00:00:00.000Z",
		renewal_reminder_sent_for: null,
		trial_reminder_sent_for: null,
		trial_lapsed_notice_sent_at: null,
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

function draftInvoiceRow(overrides: Record<string, unknown> = {}) {
	return {
		id: "inv-1",
		workspace_id: WS_A,
		token: null,
		token_revoked_at: null,
		document_type: "standard",
		invoice_number: "INV-2026-0001",
		customer_name: "Acme Ltd",
		customer_id: null,
		currency: "NGN",
		invoice_type: "one-time",
		issue_date: "2026-01-01",
		due_date: "2099-12-31",
		status: "draft",
		payment_amount: 0,
		paid_at: null,
		payment_reference: null,
		canceled_at: null,
		deleted_at: null,
		delivered_at: null,
		finalized_at: null,
		line_items: [
			{ id: "li-1", name: "Service", quantity: 1, price: 100, unit: "hour" },
		],
		compliance: null,
		fiscalization: null,
		reminder: { enabled: true, paused: false, stage: "none" },
		sync: null,
		lifecycle: {},
		notes: null,
		owner_hint: USER_A,
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-06T00:00:00.000Z",
		...overrides,
	};
}

function seedTables(invoice: Record<string, unknown>): FakeTables {
	return {
		workspaces: [
			{
				id: WS_A,
				owner_id: USER_A,
				name: "Alpha",
				invoice_number_mode: "prefix",
				invoice_number_prefix: "INV",
				next_invoice_sequence: 5,
				ai_drafting_opt_in: true,
			},
		],
		active_workspaces: [{ user_id: USER_A, workspace_id: WS_A }],
		workspace_members: [{ workspace_id: WS_A, user_id: USER_A, role: "owner" }],
		account_entitlements: [ownerEntitlement()],
		clients: [],
		invoices: [invoice],
		invoice_delivery_events: [],
	};
}

function draftRequest(body: Record<string, unknown> = {}) {
	return new Request("http://invoicly.test/api/ai/draft", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			invoiceId: "inv-1",
			prompt: "two hours of consulting",
			...body,
		}),
	});
}

let tables: FakeTables;

function seed(row: Record<string, unknown>) {
	tables = seedTables(row);
	harness.client = createFakeSupabase(tables).client;
}

describe("POST /api/ai/draft", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("drafts labelled suggestions for a draft invoice and never a computed amount", async () => {
		seed(draftInvoiceRow());

		const response = await handle({ request: draftRequest() });
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			ok: boolean;
			model: string;
			suggestions: Array<Record<string, unknown>>;
		};
		expect(body.ok).toBe(true);
		expect(body.suggestions).toHaveLength(1);
		expect(body.suggestions[0]).toMatchObject({
			name: "Consulting",
			quantity: 2,
			price: 50000,
			provenance: { source: "ai" },
		});
		// Only proposed inputs; the tax engine owns every amount on save.
		expect(body.suggestions[0]).not.toHaveProperty("total");
		expect(harness.generate).toHaveBeenCalledTimes(1);
	});

	it("refuses an issued document before any provider call", async () => {
		seed(
			draftInvoiceRow({
				status: "unpaid",
				delivered_at: "2026-01-05T00:00:00.000Z",
				finalized_at: "2026-01-05T00:00:00.000Z",
			}),
		);

		const response = await handle({ request: draftRequest() });
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			code: "AI_DRAFT_ISSUED",
		});
		expect(harness.generate).not.toHaveBeenCalled();
	});

	it("refuses a scheduled document even though it was never delivered", async () => {
		seed(
			draftInvoiceRow({
				status: "scheduled",
				scheduled_at: "2099-01-01T00:00:00.000Z",
				schedule_version: "sched-1",
			}),
		);

		const response = await handle({ request: draftRequest() });
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ code: "AI_DRAFT_ISSUED" });
		expect(harness.generate).not.toHaveBeenCalled();
	});

	it("returns a clear disabled message when the workspace has not opted in", async () => {
		seed(draftInvoiceRow());
		(
			tables.workspaces as Array<Record<string, unknown>>
		)[0].ai_drafting_opt_in = false;

		const response = await handle({ request: draftRequest() });
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			code: "AI_DRAFTING_DISABLED",
			error: expect.stringMatching(/off for this workspace/i),
		});
		expect(harness.generate).not.toHaveBeenCalled();
	});

	it("denies a Free workspace owner with the stable capability code", async () => {
		seed(draftInvoiceRow());
		tables.account_entitlements = [
			ownerEntitlement({
				status: "active",
				plan: "free",
				paid_until: "2099-01-01T00:00:00.000Z",
			}),
		];

		const response = await handle({ request: draftRequest() });
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			code: "CAPABILITY_REQUIRED",
		});
		expect(harness.generate).not.toHaveBeenCalled();
	});

	it("degrades to UNAVAILABLE when the allowance is exhausted", async () => {
		seed(draftInvoiceRow());
		harness.generate.mockImplementationOnce(async () => {
			throw new Error("daily free allocation exhausted");
		});

		const response = await handle({ request: draftRequest() });
		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({
			code: "AI_DRAFTING_UNAVAILABLE",
		});
	});

	it("rejects an empty prompt with INVALID_INPUT before any provider call", async () => {
		seed(draftInvoiceRow());

		const response = await handle({
			request: draftRequest({ prompt: "a" }),
		});
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			code: "AI_DRAFT_INVALID_INPUT",
		});
		expect(harness.generate).not.toHaveBeenCalled();
	});

	it("rate-limits per user after the fixed window is spent", async () => {
		seed(draftInvoiceRow());

		// The per-user budget is 20 per hour; the 21st call is denied.
		for (let index = 0; index < 20; index += 1) {
			const allowed = await handle({ request: draftRequest() });
			expect(allowed.status).toBe(200);
		}
		const denied = await handle({ request: draftRequest() });
		expect(denied.status).toBe(429);
		// The window is 3600s; Retry-After must match it (the old 600 did not).
		expect(denied.headers.get("Retry-After")).toBe("3600");
		expect(await denied.json()).toMatchObject({
			code: "AI_DRAFTING_RATE_LIMITED",
		});
	});

	it("404s an invoice that is not in the session's workspace", async () => {
		seed(draftInvoiceRow());

		const response = await handle({
			request: draftRequest({ invoiceId: "does-not-exist" }),
		});
		expect(response.status).toBe(404);
		expect(harness.generate).not.toHaveBeenCalled();
	});
});
