import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * M5 — GET/POST /api/ai/opt-in, over the in-memory Supabase double.
 *
 * Identity bootstrap is stubbed; the workspace row and RLS-equivalent owner
 * resolution are real, so the owner-only write rule is observed on the store.
 */

const harness = vi.hoisted(() => ({
	userId: "user-a",
	client: null as unknown,
}));

vi.mock("#/server/invoice-repository", () => ({
	getInvoiceUserContext: vi.fn(async () => ({
		client: harness.client,
		userId: harness.userId,
	})),
	getAuthenticatedInvoiceById: vi.fn(async () => null),
}));

import {
	createFakeSupabase,
	type FakeTables,
} from "#/server/data/testing/fake-db";
import { getHandler, postHandler } from "./opt-in";

const USER_A = "user-a";
const WS_A = "ws-a";

function tablesFor(overrides: {
	ownerId?: string;
	role?: "owner" | "member";
	enabled?: boolean;
	plan?: string;
}): FakeTables {
	return {
		workspaces: [
			{
				id: WS_A,
				owner_id: overrides.ownerId ?? USER_A,
				name: "Alpha",
				ai_drafting_opt_in: overrides.enabled ?? false,
			},
		],
		active_workspaces: [{ user_id: USER_A, workspace_id: WS_A }],
		workspace_members: [
			{
				workspace_id: WS_A,
				user_id: USER_A,
				role: overrides.role ?? "owner",
			},
		],
		account_entitlements: [
			{
				owner_id: overrides.ownerId ?? USER_A,
				status: "active",
				plan: overrides.plan ?? "pro",
				trial_started_at: null,
				trial_ends_at: null,
				paid_until: "2099-01-01T00:00:00.000Z",
				renewal_reminder_sent_for: null,
				trial_reminder_sent_for: null,
				trial_lapsed_notice_sent_at: null,
				created_at: "2026-01-01T00:00:00.000Z",
				updated_at: "2026-01-01T00:00:00.000Z",
			},
		],
	};
}

function request(method: string, body?: unknown) {
	return new Request("http://invoicly.test/api/ai/opt-in", {
		method,
		headers: { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}

let tables: FakeTables;

function seed(overrides: Parameters<typeof tablesFor>[0]) {
	tables = tablesFor(overrides);
	harness.client = createFakeSupabase(tables).client;
}

describe("/api/ai/opt-in", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("GET reports the workspace state, owner flag and plan allowance", async () => {
		seed({ enabled: true });

		const response = await getHandler({ request: request("GET") });
		expect(await response.json()).toEqual({
			ok: true,
			enabled: true,
			owner: true,
			planAllowed: true,
		});
	});

	it("defaults off and reports a Free owner as not plan-allowed", async () => {
		seed({ enabled: false, plan: "free" });

		const response = await getHandler({ request: request("GET") });
		expect(await response.json()).toEqual({
			ok: true,
			enabled: false,
			owner: true,
			planAllowed: false,
		});
	});

	it("lets the owner turn it on and off (reversible)", async () => {
		seed({ enabled: false });

		const on = await postHandler({
			request: request("POST", { enabled: true }),
		});
		expect(await on.json()).toEqual({ ok: true, enabled: true });
		expect(
			(tables.workspaces as Array<Record<string, unknown>>)[0]
				.ai_drafting_opt_in,
		).toBe(true);

		const off = await postHandler({
			request: request("POST", { enabled: false }),
		});
		expect(await off.json()).toEqual({ ok: true, enabled: false });
		expect(
			(tables.workspaces as Array<Record<string, unknown>>)[0]
				.ai_drafting_opt_in,
		).toBe(false);
	});

	it("refuses a member's write and leaves the setting unchanged", async () => {
		seed({ enabled: false, ownerId: "user-owner", role: "member" });

		const response = await postHandler({
			request: request("POST", { enabled: true }),
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			code: "AI_DRAFT_OWNER_REQUIRED",
		});
		expect(
			(tables.workspaces as Array<Record<string, unknown>>)[0]
				.ai_drafting_opt_in,
		).toBe(false);
	});

	it("rejects a non-boolean body without writing", async () => {
		seed({ enabled: false });

		const response = await postHandler({
			request: request("POST", { enabled: "yes" }),
		});
		expect(response.status).toBe(400);
		expect(
			(tables.workspaces as Array<Record<string, unknown>>)[0]
				.ai_drafting_opt_in,
		).toBe(false);
	});
});
