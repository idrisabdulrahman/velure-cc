import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * G2 route contract: GET /api/entitlement/capabilities.
 *
 * The UI needs a server-provided workspace decision so a member of a Pro
 * workspace sees the pipeline and a Free/Starter workspace sees an honest
 * upgrade state. The gate is faked here; the owner/member read it wraps is
 * proven in `src/server/capability-gate.test.ts`.
 */

const { getContextMock, resolveWorkspaceMock, requireCapabilityMock } =
	vi.hoisted(() => ({
		getContextMock: vi.fn(),
		resolveWorkspaceMock: vi.fn(),
		requireCapabilityMock: vi.fn(),
	}));

vi.mock("#/server/invoice-repository", () => ({
	getInvoiceUserContext: getContextMock,
}));
vi.mock("#/server/data/workspaces", () => ({
	resolveActiveWorkspaceId: resolveWorkspaceMock,
}));
vi.mock("#/server/capability-gate", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("#/server/capability-gate")>();
	return { ...actual, requireWorkspaceCapability: requireCapabilityMock };
});

import { CapabilityRequiredError } from "#/server/capability-gate";
import { handle } from "./capabilities";

const CONTEXT = { client: { tag: "user-scoped" }, userId: "user-b" };

function get() {
	return new Request("http://invoicly.test/api/entitlement/capabilities");
}

afterEach(() => vi.resetAllMocks());

describe("GET /api/entitlement/capabilities", () => {
	it("401s without a session", async () => {
		getContextMock.mockResolvedValue(null);

		const response = await handle({ request: get() });

		expect(response.status).toBe(401);
		expect(requireCapabilityMock).not.toHaveBeenCalled();
	});

	it("answers allowed:false with no workspace", async () => {
		getContextMock.mockResolvedValue(CONTEXT);
		resolveWorkspaceMock.mockResolvedValue(null);

		const response = await handle({ request: get() });

		expect(await response.json()).toMatchObject({
			ok: true,
			allowed: false,
			planId: "free",
			capabilities: [],
		});
	});

	it("returns the owner-resolved capabilities for a Pro workspace", async () => {
		getContextMock.mockResolvedValue(CONTEXT);
		resolveWorkspaceMock.mockResolvedValue("ws-b");
		requireCapabilityMock.mockResolvedValue({
			capability: "crm",
			planId: "pro",
			status: "active",
			entitlement: null,
			capabilities: [
				"delivery",
				"team_roles",
				"multi_currency",
				"ai_drafting",
				"crm",
			],
		});

		const response = await handle({ request: get() });

		expect(await response.json()).toMatchObject({
			ok: true,
			allowed: true,
			capability: "crm",
			planId: "pro",
			capabilities: expect.arrayContaining(["crm"]),
		});
	});

	it("returns allowed:false for a Free/Starter workspace without an error", async () => {
		getContextMock.mockResolvedValue(CONTEXT);
		resolveWorkspaceMock.mockResolvedValue("ws-b");
		requireCapabilityMock.mockRejectedValue(
			new CapabilityRequiredError({
				capability: "crm",
				status: "active",
				plan: "starter",
				planId: "starter",
			}),
		);

		const response = await handle({ request: get() });

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			ok: true,
			allowed: false,
			planId: "starter",
			capabilities: [],
		});
	});
});
