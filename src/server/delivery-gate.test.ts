import { describe, expect, it, vi } from "vitest";

/**
 * M2 — the delivery gate's owner-read design.
 *
 * Pins M1's caveat: the acting member's RLS client cannot read the workspace
 * owner's `account_entitlements` row, so the gate resolves the owner from the
 * workspace and reads that row through the server-scoped client. A member of a
 * Pro workspace is allowed; a member of a Free workspace is denied. Nothing is
 * ever taken from a request body.
 */

// Force the "no service-role key" fallback so the tests stay in-memory and make
// no network call; the in-memory double then plays the server-scoped client.
vi.mock("#/server/supabase", () => ({
	getSupabaseAdminClient: () => {
		throw new Error("no admin client in unit tests");
	},
}));

import {
	createFakeSupabase,
	type FakeTables,
} from "#/server/data/testing/fake-db";
import {
	CapabilityRequiredError,
	ownerHasDeliveryCapability,
	ownersWithDeliveryCapability,
	requireDeliveryCapability,
	resolveWorkspaceOwnerId,
} from "./delivery-gate";

const OWNER = "owner-1";
const MEMBER = "member-1";
const WS = "ws-1";

function entitlement(ownerId: string, overrides: Record<string, unknown> = {}) {
	return {
		owner_id: ownerId,
		status: "active",
		trial_started_at: null,
		trial_ends_at: null,
		plan: "pro",
		paid_until: "2099-01-01T00:00:00.000Z",
		renewal_reminder_sent_for: null,
		trial_reminder_sent_for: null,
		trial_lapsed_notice_sent_at: null,
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

function makeTables(rows: Array<Record<string, unknown>>): FakeTables {
	return {
		workspaces: [{ id: WS, owner_id: OWNER, name: "Alpha" }],
		workspace_members: [
			{ workspace_id: WS, user_id: OWNER, role: "owner" },
			{ workspace_id: WS, user_id: MEMBER, role: "member" },
		],
		account_entitlements: rows,
	};
}

function client(rows: Array<Record<string, unknown>>) {
	return createFakeSupabase(makeTables(rows)).client;
}

const CONTEXT = (fallbackClient: ReturnType<typeof client>) => ({
	client: fallbackClient,
	userId: MEMBER,
	workspaceId: WS,
	requestId: "req-1",
});

describe("requireDeliveryCapability", () => {
	it("allows a member of a Pro workspace by reading the OWNER's row", async () => {
		// The acting member's own row is Free; the workspace owner's row is Pro.
		// Only the owner's row may decide, so this must be allowed.
		const fake = client([
			entitlement(MEMBER, { status: "expired", plan: null, paid_until: null }),
			entitlement(OWNER),
		]);

		const decision = await requireDeliveryCapability(CONTEXT(fake));

		expect(decision).toMatchObject({
			capability: "delivery",
			planId: "pro",
			status: "active",
		});
	});

	it("denies a member of a Free workspace", async () => {
		const fake = client([
			entitlement(OWNER, {
				plan: "free",
				paid_until: "2099-01-01T00:00:00.000Z",
			}),
		]);

		const error = await requireDeliveryCapability(CONTEXT(fake)).catch(
			(caught: unknown) => caught,
		);

		expect(error).toBeInstanceOf(CapabilityRequiredError);
		expect(error).toMatchObject({
			code: "CAPABILITY_REQUIRED",
			capability: "delivery",
			planId: "free",
		});
	});

	it("denies a live trial, because a trial is Free-tier for capabilities", async () => {
		const fake = client([
			entitlement(OWNER, {
				status: "trial",
				plan: null,
				paid_until: null,
				trial_ends_at: "2099-12-31T00:00:00.000Z",
			}),
		]);

		await expect(
			requireDeliveryCapability(CONTEXT(fake)),
		).rejects.toMatchObject({
			code: "CAPABILITY_REQUIRED",
			status: "trial",
			planId: "free",
		});
	});

	it("fails closed when the workspace has no resolvable owner", async () => {
		const fake = createFakeSupabase({
			workspaces: [],
			account_entitlements: [],
		}).client;

		await expect(
			requireDeliveryCapability(CONTEXT(fake)),
		).rejects.toBeInstanceOf(CapabilityRequiredError);
	});
});

describe("owner-scoped helpers", () => {
	it("resolves the owner from the workspace row", async () => {
		const fake = client([entitlement(OWNER)]);
		await expect(resolveWorkspaceOwnerId(fake, WS)).resolves.toBe(OWNER);
	});

	it("fails closed for a missing row or a lapsed period", async () => {
		const missing = client([]);
		await expect(ownerHasDeliveryCapability(missing, OWNER)).resolves.toBe(
			false,
		);

		const lapsed = client([
			entitlement(OWNER, { paid_until: "2020-01-01T00:00:00.000Z" }),
		]);
		await expect(ownerHasDeliveryCapability(lapsed, OWNER)).resolves.toBe(
			false,
		);
	});

	it("batches owners into the subset that may deliver", async () => {
		const fake = client([
			entitlement("pro-owner"),
			entitlement("free-owner", {
				plan: "free",
				paid_until: "2099-01-01T00:00:00.000Z",
			}),
			entitlement("trial-owner", {
				status: "trial",
				plan: null,
				paid_until: null,
				trial_ends_at: "2099-12-31T00:00:00.000Z",
			}),
		]);

		const allowed = await ownersWithDeliveryCapability(fake, [
			"pro-owner",
			"free-owner",
			"trial-owner",
			"absent-owner",
		]);

		expect([...allowed]).toEqual(["pro-owner"]);
	});
});
