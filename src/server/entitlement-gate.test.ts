import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountEntitlement } from "#/lib/entitlement";

/**
 * M1 — the one server capability gate.
 *
 * The pure matrix is covered in `src/lib/entitlement.test.ts`; this suite pins
 * the server boundary: the owner comes from the verified context (never the
 * body), the row is read once, a lapsed period or a read failure fails closed
 * to Free, and both the allow and deny paths leave an auditable log line.
 */

const { getMyEntitlementMock } = vi.hoisted(() => ({
	getMyEntitlementMock: vi.fn(),
}));

vi.mock("#/server/data/entitlements", () => ({
	getMyEntitlement: getMyEntitlementMock,
}));

import { CapabilityRequiredError, requireCapability } from "./entitlement-gate";

const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const CLIENT = { tag: "session-scoped" } as never;

const CONTEXT = {
	client: CLIENT,
	userId: "owner-1",
	workspaceId: "ws-1",
	requestId: "req-1",
	resource: "workspace_members",
};

function entitlement(
	overrides: Partial<AccountEntitlement> = {},
): AccountEntitlement {
	return {
		ownerId: "owner-1",
		status: "trial",
		trialStartedAt: iso(-DAY_MS),
		trialEndsAt: iso(13 * DAY_MS),
		plan: null,
		paidUntil: null,
		createdAt: iso(-DAY_MS),
		updatedAt: iso(-DAY_MS),
		...overrides,
	};
}

let logSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
	warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
	vi.clearAllMocks();
	logSpy.mockRestore();
	warnSpy.mockRestore();
});

function loggedPayload(spy: ReturnType<typeof vi.spyOn>) {
	const raw = spy.mock.calls.at(-1)?.[0];
	return typeof raw === "string" ? JSON.parse(raw) : raw;
}

describe("requireCapability", () => {
	it("reads the verified owner's row once and allows Pro team roles", async () => {
		getMyEntitlementMock.mockResolvedValue(
			entitlement({
				status: "active",
				plan: "pro",
				paidUntil: iso(DAY_MS),
			}),
		);

		const decision = await requireCapability(CONTEXT, "team_roles", NOW);

		expect(getMyEntitlementMock).toHaveBeenCalledTimes(1);
		expect(getMyEntitlementMock).toHaveBeenCalledWith(CLIENT, "owner-1");
		expect(decision).toMatchObject({
			capability: "team_roles",
			planId: "pro",
			status: "active",
		});
		expect(loggedPayload(logSpy)).toMatchObject({
			event: "entitlement.capability_allowed",
			actor: "owner-1",
			workspaceId: "ws-1",
			ownerId: "owner-1",
			resource: "workspace_members",
			action: "require_capability",
			capability: "team_roles",
			result: "allowed",
			planId: "pro",
		});
		expect(loggedPayload(logSpy).ts).toEqual(expect.any(String));
	});

	it("denies team roles to a Starter owner with a stable code and reason", async () => {
		getMyEntitlementMock.mockResolvedValue(
			entitlement({
				status: "active",
				plan: "starter",
				paidUntil: iso(DAY_MS),
			}),
		);

		const error = await requireCapability(CONTEXT, "team_roles", NOW).catch(
			(caught: unknown) => caught,
		);

		expect(error).toBeInstanceOf(CapabilityRequiredError);
		expect(error).toMatchObject({
			code: "CAPABILITY_REQUIRED",
			capability: "team_roles",
			planId: "starter",
			status: "active",
			reason: expect.stringMatching(/member invitations/i),
		});
		expect(loggedPayload(warnSpy)).toMatchObject({
			event: "entitlement.capability_denied",
			actor: "owner-1",
			workspaceId: "ws-1",
			ownerId: "owner-1",
			capability: "team_roles",
			result: "denied",
			planId: "starter",
		});
	});

	it("gives each capability its own refusal copy", async () => {
		getMyEntitlementMock.mockResolvedValue(
			entitlement({ status: "active", plan: "free" }),
		);

		const reasons: Record<string, string> = {};
		for (const capability of ["multi_currency", "ai_drafting"] as const) {
			let reason = "";
			await requireCapability(CONTEXT, capability, NOW).then(
				() => {
					throw new Error("expected a capability refusal");
				},
				(caught: unknown) => {
					reason = (caught as CapabilityRequiredError).reason;
				},
			);
			reasons[capability] = reason;
		}

		// Distinct, capability-specific copy beats the old shared placeholder.
		expect(reasons.multi_currency).toMatch(/multi-currency/i);
		expect(reasons.ai_drafting).toMatch(/AI drafting/i);
		expect(reasons.multi_currency).not.toBe(reasons.ai_drafting);
	});

	it("allows delivery to Starter, the paid difference it buys", async () => {
		getMyEntitlementMock.mockResolvedValue(
			entitlement({
				status: "active",
				plan: "starter",
				paidUntil: iso(DAY_MS),
			}),
		);

		const decision = await requireCapability(CONTEXT, "delivery", NOW);

		expect(decision.planId).toBe("starter");
		expect(decision.capabilities).toEqual(["delivery"]);
	});

	it("treats a live trial as Free: no delivery and no team roles", async () => {
		getMyEntitlementMock.mockResolvedValue(entitlement());

		for (const capability of ["delivery", "team_roles"] as const) {
			await expect(
				requireCapability(CONTEXT, capability, NOW),
			).rejects.toMatchObject({
				code: "CAPABILITY_REQUIRED",
				status: "trial",
				planId: "free",
			});
		}
	});

	it("fails a lapsed active Pro period closed to Free", async () => {
		getMyEntitlementMock.mockResolvedValue(
			entitlement({
				status: "active",
				plan: "pro",
				paidUntil: iso(-DAY_MS),
			}),
		);

		await expect(
			requireCapability(CONTEXT, "delivery", NOW),
		).rejects.toMatchObject({
			code: "CAPABILITY_REQUIRED",
			status: "expired",
			planId: "free",
		});
	});

	it.each([null, "", "enterprise", "growth"])(
		"fails an active row with plan %j closed to Free",
		async (plan) => {
			getMyEntitlementMock.mockResolvedValue(
				entitlement({
					status: "active",
					plan,
					paidUntil: iso(DAY_MS),
				}),
			);

			await expect(
				requireCapability(CONTEXT, "delivery", NOW),
			).rejects.toMatchObject({
				code: "CAPABILITY_REQUIRED",
				planId: "free",
			});
		},
	);

	it("keeps every capability on an internal account", async () => {
		getMyEntitlementMock.mockResolvedValue(
			entitlement({ status: "internal", plan: null }),
		);

		for (const capability of [
			"delivery",
			"team_roles",
			"multi_currency",
			"ai_drafting",
			"crm",
		] as const) {
			const decision = await requireCapability(CONTEXT, capability, NOW);
			expect(decision.planId).toBe("internal");
		}
	});

	it("fails closed on a missing row", async () => {
		getMyEntitlementMock.mockResolvedValue(null);

		await expect(
			requireCapability(CONTEXT, "team_roles", NOW),
		).rejects.toMatchObject({
			code: "CAPABILITY_REQUIRED",
			planId: "free",
			status: "expired",
		});
	});

	it("fails closed when the entitlement read throws", async () => {
		getMyEntitlementMock.mockRejectedValue(new Error("network"));

		await expect(
			requireCapability(CONTEXT, "team_roles", NOW),
		).rejects.toMatchObject({
			code: "CAPABILITY_REQUIRED",
			planId: "free",
		});
		expect(loggedPayload(warnSpy)).toMatchObject({
			event: "entitlement.capability_denied",
			result: "read_error",
		});
	});

	it("reads the workspace owner's row, not the acting member's", async () => {
		getMyEntitlementMock.mockResolvedValue(
			entitlement({
				ownerId: "workspace-owner",
				status: "active",
				plan: "pro",
				paidUntil: iso(DAY_MS),
			}),
		);

		await requireCapability(
			{ ...CONTEXT, userId: "member-1", ownerId: "workspace-owner" },
			"delivery",
			NOW,
		);

		expect(getMyEntitlementMock).toHaveBeenCalledWith(
			CLIENT,
			"workspace-owner",
		);
		expect(loggedPayload(logSpy)).toMatchObject({
			actor: "member-1",
			ownerId: "workspace-owner",
			result: "allowed",
		});
	});
});
