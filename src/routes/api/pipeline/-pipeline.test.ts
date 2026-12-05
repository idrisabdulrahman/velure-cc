import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * G2 route contract: GET /api/pipeline/board and POST /api/pipeline/opportunities.
 *
 * The session, the workspace resolution, the capability gate and the data layer
 * are faked; the handlers' gate-before-work order, tenant scoping and error
 * mapping run for real. The owner/member capability decision itself is proven in
 * `src/server/capability-gate.test.ts`; here the gate is stubbed so the route
 * contract is isolated.
 */

const {
	getContextMock,
	resolveWorkspaceMock,
	requireCapabilityMock,
	getBoardMock,
	createMock,
	updateMock,
	moveMock,
	archiveMock,
	convertMock,
} = vi.hoisted(() => ({
	getContextMock: vi.fn(),
	resolveWorkspaceMock: vi.fn(),
	requireCapabilityMock: vi.fn(),
	getBoardMock: vi.fn(),
	createMock: vi.fn(),
	updateMock: vi.fn(),
	moveMock: vi.fn(),
	archiveMock: vi.fn(),
	convertMock: vi.fn(),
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
vi.mock("#/server/data/pipeline", () => ({
	getPipelineBoard: getBoardMock,
	createOpportunity: createMock,
	updateOpportunity: updateMock,
	moveOpportunityStage: moveMock,
	archiveOpportunity: archiveMock,
	convertOpportunityToProforma: convertMock,
}));

import { CapabilityRequiredError } from "#/server/capability-gate";
import { handle as handleBoard } from "./board";
import { handle as handleOpportunities } from "./opportunities";

const CONTEXT = { client: { tag: "user-scoped" }, userId: "user-b" };

function boardRequest() {
	return new Request("http://invoicly.test/api/pipeline/board");
}

function oppRequest(body: unknown) {
	return new Request("http://invoicly.test/api/pipeline/opportunities", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

function allow() {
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
}

function deny(planId: "free" | "starter" = "free") {
	requireCapabilityMock.mockRejectedValue(
		new CapabilityRequiredError({
			capability: "crm",
			status: "active",
			plan: planId,
			planId,
		}),
	);
}

afterEach(() => vi.resetAllMocks());

describe("GET /api/pipeline/board", () => {
	it("401s without a session and reads nothing", async () => {
		getContextMock.mockResolvedValue(null);

		const response = await handleBoard({ request: boardRequest() });

		expect(response.status).toBe(401);
		expect(getBoardMock).not.toHaveBeenCalled();
		expect(requireCapabilityMock).not.toHaveBeenCalled();
	});

	it("403s when the session has no active workspace", async () => {
		getContextMock.mockResolvedValue(CONTEXT);
		resolveWorkspaceMock.mockResolvedValue(null);

		const response = await handleBoard({ request: boardRequest() });

		expect(response.status).toBe(403);
		expect(getBoardMock).not.toHaveBeenCalled();
	});

	it("checks the workspace OWNER's `crm` capability server-side", async () => {
		getContextMock.mockResolvedValue(CONTEXT);
		resolveWorkspaceMock.mockResolvedValue("ws-b");
		allow();
		getBoardMock.mockResolvedValue({ stages: [], opportunities: [] });

		await handleBoard({ request: boardRequest() });

		// The gate is asked for `crm` on the session-resolved workspace, with
		// no tenant handle taken from the request.
		expect(requireCapabilityMock).toHaveBeenCalledWith(
			expect.objectContaining({
				client: CONTEXT.client,
				userId: CONTEXT.userId,
				workspaceId: "ws-b",
				capability: "crm",
			}),
		);
	});

	it("403s a Free/Starter workspace before the data layer runs", async () => {
		getContextMock.mockResolvedValue(CONTEXT);
		resolveWorkspaceMock.mockResolvedValue("ws-b");
		deny("starter");

		const response = await handleBoard({ request: boardRequest() });

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			ok: false,
			code: "CAPABILITY_REQUIRED",
			capability: "crm",
			planId: "starter",
		});
		expect(getBoardMock).not.toHaveBeenCalled();
	});

	it("returns the board for an allowed (Pro) workspace", async () => {
		getContextMock.mockResolvedValue(CONTEXT);
		resolveWorkspaceMock.mockResolvedValue("ws-b");
		allow();
		getBoardMock.mockResolvedValue({
			stages: [
				{
					id: "s1",
					workspaceId: "ws-b",
					name: "Lead",
					sortOrder: 1,
					kind: "open",
				},
			],
			opportunities: [],
		});

		const response = await handleBoard({ request: boardRequest() });

		expect(response.status).toBe(200);
		expect(getBoardMock).toHaveBeenCalledWith(CONTEXT.client, CONTEXT.userId);
		expect(await response.json()).toMatchObject({
			ok: true,
			board: { stages: [{ id: "s1" }] },
		});
	});
});

describe("POST /api/pipeline/opportunities", () => {
	function arrangeAllowed() {
		getContextMock.mockResolvedValue(CONTEXT);
		resolveWorkspaceMock.mockResolvedValue("ws-b");
		allow();
	}

	it("401s without a session and writes nothing", async () => {
		getContextMock.mockResolvedValue(null);

		const response = await handleOpportunities({
			request: oppRequest({ action: "create", clientId: "c1", title: "Deal" }),
		});

		expect(response.status).toBe(401);
		expect(createMock).not.toHaveBeenCalled();
	});

	it("403s a non-Pro workspace before the body is parsed", async () => {
		getContextMock.mockResolvedValue(CONTEXT);
		resolveWorkspaceMock.mockResolvedValue("ws-b");
		deny("free");

		const response = await handleOpportunities({
			request: oppRequest({ action: "create", clientId: "c1", title: "Deal" }),
		});

		expect(response.status).toBe(403);
		expect(createMock).not.toHaveBeenCalled();
	});

	it("creates an opportunity through the session-scoped data layer", async () => {
		arrangeAllowed();
		createMock.mockResolvedValue("opp-1");

		const response = await handleOpportunities({
			request: oppRequest({
				action: "create",
				clientId: "c1",
				title: "Deal",
				value: 100,
				// Forged tenancy handles must never be forwarded.
				workspaceId: "ws-a",
				userId: "user-a",
			}),
		});

		expect(response.status).toBe(201);
		expect(await response.json()).toEqual({ ok: true, id: "opp-1" });
		expect(createMock).toHaveBeenCalledTimes(1);
		const [client, userId, input] = createMock.mock.calls[0] as [
			unknown,
			string,
			Record<string, unknown>,
		];
		expect(client).toBe(CONTEXT.client);
		expect(userId).toBe(CONTEXT.userId);
		expect(input).not.toHaveProperty("workspaceId");
		expect(input).not.toHaveProperty("userId");
	});

	it("dispatches update, move, archive and convert to the data layer", async () => {
		arrangeAllowed();
		updateMock.mockResolvedValue("opp-1");
		moveMock.mockResolvedValue("opp-1");
		archiveMock.mockResolvedValue("opp-1");
		convertMock.mockResolvedValue({ id: "inv-1", created: true });

		await handleOpportunities({
			request: oppRequest({ action: "update", id: "opp-1", title: "Renamed" }),
		});
		await handleOpportunities({
			request: oppRequest({ action: "move", id: "opp-1", stageId: "s2" }),
		});
		await handleOpportunities({
			request: oppRequest({ action: "archive", id: "opp-1" }),
		});
		const converted = await handleOpportunities({
			request: oppRequest({ action: "convert", id: "opp-1" }),
		});

		expect(updateMock).toHaveBeenCalledWith(
			CONTEXT.client,
			CONTEXT.userId,
			"opp-1",
			{ title: "Renamed" },
		);
		expect(moveMock).toHaveBeenCalledWith(
			CONTEXT.client,
			CONTEXT.userId,
			"opp-1",
			"s2",
		);
		expect(archiveMock).toHaveBeenCalledWith(
			CONTEXT.client,
			CONTEXT.userId,
			"opp-1",
		);
		expect(convertMock).toHaveBeenCalledWith(
			CONTEXT.client,
			CONTEXT.userId,
			"opp-1",
		);
		expect(await converted.json()).toEqual({
			ok: true,
			id: "inv-1",
			created: true,
		});
	});

	it("400s an invalid body for an allowed workspace", async () => {
		arrangeAllowed();

		const response = await handleOpportunities({
			request: oppRequest({ action: "nonsense" }),
		});

		expect(response.status).toBe(400);
		expect(createMock).not.toHaveBeenCalled();
	});

	it("maps a foreign id to 404, not a leak", async () => {
		arrangeAllowed();
		createMock.mockRejectedValue(new Error("Client not found."));

		const response = await handleOpportunities({
			request: oppRequest({
				action: "create",
				clientId: "foreign",
				title: "Deal",
			}),
		});

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({
			ok: false,
			error: "Client not found.",
		});
	});

	it("maps a viewer's write refusal to 403", async () => {
		arrangeAllowed();
		moveMock.mockRejectedValue(
			new Error("You do not have permission to change the pipeline."),
		);

		const response = await handleOpportunities({
			request: oppRequest({ action: "move", id: "opp-1", stageId: "s2" }),
		});

		expect(response.status).toBe(403);
	});
});
