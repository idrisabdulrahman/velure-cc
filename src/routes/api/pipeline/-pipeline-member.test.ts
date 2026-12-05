import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * G2 — the member-of-Pro case, end to end through the board route.
 *
 * This is why H1 could not gate the pipeline in its data layer: a MEMBER of a
 * Pro workspace owns no entitlement row, so only an owner-resolved server read
 * can allow them. Here the real gate, the real data layer and a fake Supabase
 * double run together; only the request session is faked.
 */

const { getContextMock } = vi.hoisted(() => ({ getContextMock: vi.fn() }));

vi.mock("#/server/invoice-repository", () => ({
	getInvoiceUserContext: getContextMock,
}));
vi.mock("#/server/supabase", () => ({
	getSupabaseAdminClient: () => {
		throw new Error("no admin client in unit tests");
	},
}));

import {
	createFakeSupabase,
	type FakeTables,
} from "#/server/data/testing/fake-db";
import { handle as handleBoard } from "./board";

const OWNER = "owner-1";
const MEMBER = "member-1";
const WS = "ws-1";

function entitlement(plan: string, overrides: Record<string, unknown> = {}) {
	return {
		owner_id: OWNER,
		status: "active",
		trial_started_at: null,
		trial_ends_at: null,
		plan,
		paid_until: "2099-01-01T00:00:00.000Z",
		renewal_reminder_sent_for: null,
		trial_reminder_sent_for: null,
		trial_lapsed_notice_sent_at: null,
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

function seed(plan: string): FakeTables {
	return {
		workspaces: [{ id: WS, owner_id: OWNER, name: "Alpha" }],
		workspace_members: [
			{ workspace_id: WS, user_id: OWNER, role: "owner" },
			{ workspace_id: WS, user_id: MEMBER, role: "member" },
		],
		active_workspaces: [{ user_id: MEMBER, workspace_id: WS }],
		account_entitlements: [entitlement(plan)],
		pipeline_stages: [
			{
				id: "stage-1",
				workspace_id: WS,
				name: "Lead",
				sort_order: 10,
				kind: "open",
				created_at: "2026-01-01T00:00:00.000Z",
				updated_at: "2026-01-01T00:00:00.000Z",
			},
		],
		opportunities: [],
	};
}

function arrange(plan: string) {
	const fake = createFakeSupabase(seed(plan)).client;
	getContextMock.mockResolvedValue({ client: fake, userId: MEMBER });
}

function boardRequest() {
	return new Request("http://invoicly.test/api/pipeline/board");
}

afterEach(() => vi.resetAllMocks());

describe("GET /api/pipeline/board — owner-resolved capability", () => {
	it("allows a member of a Pro workspace and returns the board", async () => {
		arrange("pro");

		const response = await handleBoard({ request: boardRequest() });

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			ok: boolean;
			board: { stages: Array<{ name: string }> };
		};
		expect(body.ok).toBe(true);
		expect(body.board.stages.map((stage) => stage.name)).toEqual(["Lead"]);
	});

	it("refuses a member of a Free workspace", async () => {
		arrange("free");

		const response = await handleBoard({ request: boardRequest() });

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			code: "CAPABILITY_REQUIRED",
			capability: "crm",
			planId: "free",
		});
	});

	it("refuses a member of a Starter workspace", async () => {
		arrange("starter");

		const response = await handleBoard({ request: boardRequest() });

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			code: "CAPABILITY_REQUIRED",
			capability: "crm",
			planId: "starter",
		});
	});
});
