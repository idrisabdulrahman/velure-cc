import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Supabase } from "#/server/data/workspaces";
import {
	getAuthenticatedInvoiceById,
	getInvoiceUserContext,
} from "#/server/invoice-repository";
import { getSupabaseAdminClient } from "#/server/supabase";
import { handle } from "./audit";

vi.mock("#/server/invoice-repository", () => ({
	getInvoiceUserContext: vi.fn(),
	getAuthenticatedInvoiceById: vi.fn(),
}));
vi.mock("#/server/supabase", () => ({
	getSupabaseAdminClient: vi.fn(),
}));

/**
 * G1 — contract tests for POST /api/invoice/audit, the ONLY server entry
 * point for browser-initiated audit writes.
 *
 * The session and the database are faked — including the session-scoped
 * invoice lookup (`getAuthenticatedInvoiceById`) that gates `invoice`
 * resource references — the handler, its validation schema and the real
 * `recordInvoiceAudit` service run unmocked, so these tests exercise the
 * real server path a UI-driven write takes.
 */

const USER_ID = "session-user-1";
const WORKSPACE_ID = "00000000-0000-4000-8000-0000000000aa";

function createSessionClient(
	activeWorkspaces: Array<{ data: Record<string, unknown> | null } | null>,
) {
	const client = {
		from: () => {
			const next = () =>
				activeWorkspaces.shift() ?? { data: null, error: null };
			const builder: Record<string, unknown> = {};
			builder.select = () => builder;
			builder.eq = () => builder;
			builder.maybeSingle = async () => next();
			return builder;
		},
	};
	return client as unknown as Supabase;
}

function installAdminCapture() {
	const rows: Array<Record<string, unknown>> = [];
	let failure: { message: string } | null = null;
	vi.mocked(getSupabaseAdminClient).mockReturnValue({
		from: () => ({
			insert: (row: Record<string, unknown>) => {
				if (!failure) rows.push(row);
				return Promise.resolve({ error: failure });
			},
		}),
	} as never);
	return {
		rows,
		failWith(message: string) {
			failure = { message };
		},
	};
}

function post(body: string, headers: Record<string, string> = {}) {
	return new Request("http://invoicly.test/api/invoice/audit", {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body,
	});
}

beforeEach(() => {
	vi.mocked(getInvoiceUserContext).mockReset();
	vi.mocked(getSupabaseAdminClient).mockReset();
	// Default: the session-scoped invoice lookup resolves any id in the
	// caller's workspace (the DB is faked like the session); the tenancy
	// tests below override it per case.
	vi.mocked(getAuthenticatedInvoiceById).mockReset();
	vi.mocked(getAuthenticatedInvoiceById).mockResolvedValue({
		id: "inv-1",
	} as never);
});

describe("POST /api/invoice/audit", () => {
	it("writes exactly one row with the session actor and resolved workspace", async () => {
		const admin = installAdminCapture();
		const client = createSessionClient([
			{ data: { workspace_id: WORKSPACE_ID } },
		]);
		vi.mocked(getInvoiceUserContext).mockResolvedValue({
			userId: USER_ID,
			client,
		} as never);

		const response = await handle({
			request: post(
				JSON.stringify({
					action: "invoice.edit",
					resourceId: "inv-1",
					before: { id: "inv-1", status: "draft" },
					after: { id: "inv-1", customerName: "Acme Ltd" },
					message: "Saved invoice changes.",
				}),
			),
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true });
		expect(admin.rows).toHaveLength(1);
		expect(admin.rows[0]).toEqual({
			workspace_id: WORKSPACE_ID,
			actor_id: USER_ID,
			actor_type: "user",
			action: "invoice.edit",
			resource_type: "invoice",
			resource_id: "inv-1",
			before_payload: { id: "inv-1", status: "draft" },
			after_payload: { id: "inv-1", customerName: "Acme Ltd" },
			message: "Saved invoice changes.",
		});
	});

	it("derives identity server-side: client-supplied actor, workspace and user ids are dropped", async () => {
		const admin = installAdminCapture();
		const client = createSessionClient([
			{ data: { workspace_id: WORKSPACE_ID } },
		]);
		vi.mocked(getInvoiceUserContext).mockResolvedValue({
			userId: USER_ID,
			client,
		} as never);

		const response = await handle({
			request: post(
				JSON.stringify({
					action: "invoice.cancel",
					resourceId: "inv-1",
					actor: { type: "system", id: "service-role" },
					actorId: "someone-else",
					actor_id: "someone-else",
					actorType: "system",
					workspaceId: "00000000-0000-4000-8000-0000000000ff",
					workspace_id: "00000000-0000-4000-8000-0000000000ff",
					userId: "forged-user",
					created_at: "2020-01-01T00:00:00.000Z",
				}),
			),
		});

		expect(response.status).toBe(200);
		expect(admin.rows).toHaveLength(1);
		expect(admin.rows[0]).toMatchObject({
			workspace_id: WORKSPACE_ID,
			actor_id: USER_ID,
			actor_type: "user",
			action: "invoice.cancel",
		});
	});

	it("rejects unauthenticated writes without touching the table", async () => {
		const admin = installAdminCapture();
		vi.mocked(getInvoiceUserContext).mockResolvedValue(null);

		const response = await handle({
			request: post(JSON.stringify({ action: "invoice.create" })),
		});

		expect(response.status).toBe(401);
		expect(admin.rows).toHaveLength(0);
		expect(getSupabaseAdminClient).not.toHaveBeenCalled();
	});

	it("rejects malformed JSON and unknown actions with 400", async () => {
		const admin = installAdminCapture();
		const client = createSessionClient([]);
		vi.mocked(getInvoiceUserContext).mockResolvedValue({
			userId: USER_ID,
			client,
		} as never);

		const malformed = await handle({ request: post("{oops") });
		expect(malformed.status).toBe(400);

		const unknownAction = await handle({
			request: post(JSON.stringify({ action: "invoice.void" })),
		});
		expect(unknownAction.status).toBe(400);

		const oversizedMessage = await handle({
			request: post(
				JSON.stringify({ action: "invoice.edit", message: "x".repeat(501) }),
			),
		});
		expect(oversizedMessage.status).toBe(400);

		expect(admin.rows).toHaveLength(0);
	});

	it("accepts the WP8 invoice.delete action through the one audit endpoint", async () => {
		// `invoice.delete` joined the taxonomy in 20261020000002; the zod enum
		// derives from INVOICE_AUDIT_ACTIONS, so the route must take it now.
		const admin = installAdminCapture();
		const client = createSessionClient([
			{ data: { workspace_id: WORKSPACE_ID } },
		]);
		vi.mocked(getInvoiceUserContext).mockResolvedValue({
			userId: USER_ID,
			client,
		} as never);

		const response = await handle({
			request: post(
				JSON.stringify({
					action: "invoice.delete",
					resourceId: "inv-1",
					message:
						"Blocked: issued invoices cannot be deleted; cancel instead.",
				}),
			),
		});

		expect(response.status).toBe(200);
		expect(admin.rows).toHaveLength(1);
		expect(admin.rows[0]).toMatchObject({
			action: "invoice.delete",
			workspace_id: WORKSPACE_ID,
			resource_id: "inv-1",
		});
	});

	it("refuses bodies over the request limit", async () => {
		const admin = installAdminCapture();
		const client = createSessionClient([]);
		vi.mocked(getInvoiceUserContext).mockResolvedValue({
			userId: USER_ID,
			client,
		} as never);

		const response = await handle({
			request: post("{}", { "content-length": String(512 * 1024) }),
		});

		expect(response.status).toBe(413);
		expect(admin.rows).toHaveLength(0);
	});

	it("fails closed with 500 when the append-only insert is refused", async () => {
		const admin = installAdminCapture();
		admin.failWith("audit insert refused");
		const client = createSessionClient([
			{ data: { workspace_id: WORKSPACE_ID } },
		]);
		vi.mocked(getInvoiceUserContext).mockResolvedValue({
			userId: USER_ID,
			client,
		} as never);

		const response = await handle({
			request: post(JSON.stringify({ action: "invoice.create" })),
		});

		expect(response.status).toBe(500);
		expect(admin.rows).toHaveLength(0);
	});

	it("accepts an invoice entry referencing the caller's own invoice", async () => {
		const admin = installAdminCapture();
		const client = createSessionClient([
			{ data: { workspace_id: WORKSPACE_ID } },
		]);
		vi.mocked(getInvoiceUserContext).mockResolvedValue({
			userId: USER_ID,
			client,
		} as never);

		const response = await handle({
			request: post(
				JSON.stringify({ action: "invoice.edit", resourceId: "inv-own" }),
			),
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true });
		// The lookup runs with the session-scoped context, never with a
		// client-supplied identity.
		expect(getAuthenticatedInvoiceById).toHaveBeenCalledWith("inv-own", {
			userId: USER_ID,
			client,
		});
		expect(admin.rows).toHaveLength(1);
		expect(admin.rows[0]).toMatchObject({ resource_id: "inv-own" });
	});

	it("rejects an invoice entry referencing a foreign or unknown invoice with 404", async () => {
		const admin = installAdminCapture();
		// The session-scoped lookup misses: the id belongs to another
		// workspace, or does not exist — indistinguishable to the caller.
		vi.mocked(getAuthenticatedInvoiceById).mockResolvedValue(null);
		const client = createSessionClient([
			{ data: { workspace_id: WORKSPACE_ID } },
		]);
		vi.mocked(getInvoiceUserContext).mockResolvedValue({
			userId: USER_ID,
			client,
		} as never);

		const response = await handle({
			request: post(
				JSON.stringify({
					action: "invoice.edit",
					resourceId: "inv-foreign",
					before: { status: "draft" },
				}),
			),
		});

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({
			ok: false,
			error: "Invoice not found.",
		});
		expect(admin.rows).toHaveLength(0);
	});

	it("enforces the invoice check even when resourceType is omitted", async () => {
		const admin = installAdminCapture();
		vi.mocked(getAuthenticatedInvoiceById).mockResolvedValue(null);
		const client = createSessionClient([
			{ data: { workspace_id: WORKSPACE_ID } },
		]);
		vi.mocked(getInvoiceUserContext).mockResolvedValue({
			userId: USER_ID,
			client,
		} as never);

		const response = await handle({
			request: post(
				JSON.stringify({ action: "invoice.create", resourceId: "inv-x" }),
			),
		});

		expect(response.status).toBe(404);
		expect(admin.rows).toHaveLength(0);
	});

	it("leaves non-invoice resource types unchanged (no lookup, no 404)", async () => {
		const admin = installAdminCapture();
		const client = createSessionClient([
			{ data: { workspace_id: WORKSPACE_ID } },
		]);
		vi.mocked(getInvoiceUserContext).mockResolvedValue({
			userId: USER_ID,
			client,
		} as never);

		const response = await handle({
			request: post(
				JSON.stringify({
					action: "invoice.export",
					resourceType: "invoice_export",
					resourceId: "batch-1",
				}),
			),
		});

		expect(response.status).toBe(200);
		expect(getAuthenticatedInvoiceById).not.toHaveBeenCalled();
		expect(admin.rows).toHaveLength(1);
		expect(admin.rows[0]).toMatchObject({
			resource_type: "invoice_export",
			resource_id: "batch-1",
		});
	});

	it("accepts a pipeline action referencing the caller's own opportunity", async () => {
		const admin = installAdminCapture();
		// Order follows the handler: the opportunity tenancy check runs first,
		// then recordInvoiceAudit resolves the active workspace.
		const client = createSessionClient([
			{ data: { id: "opp-1" } },
			{ data: { workspace_id: WORKSPACE_ID } },
		]);
		vi.mocked(getInvoiceUserContext).mockResolvedValue({
			userId: USER_ID,
			client,
		} as never);

		const response = await handle({
			request: post(
				JSON.stringify({
					action: "opportunity.stage_change",
					resourceType: "opportunity",
					resourceId: "opp-1",
					before: { stageId: "stage-lead" },
					after: { stageId: "stage-won" },
				}),
			),
		});

		expect(response.status).toBe(200);
		expect(getAuthenticatedInvoiceById).not.toHaveBeenCalled();
		expect(admin.rows).toHaveLength(1);
		expect(admin.rows[0]).toMatchObject({
			action: "opportunity.stage_change",
			workspace_id: WORKSPACE_ID,
			resource_type: "opportunity",
			resource_id: "opp-1",
		});
	});

	it("rejects an opportunity entry referencing a foreign or unknown opportunity with 404", async () => {
		const admin = installAdminCapture();
		const client = createSessionClient([{ data: null }]);
		vi.mocked(getInvoiceUserContext).mockResolvedValue({
			userId: USER_ID,
			client,
		} as never);

		const response = await handle({
			request: post(
				JSON.stringify({
					action: "opportunity.convert",
					resourceType: "opportunity",
					resourceId: "opp-foreign",
				}),
			),
		});

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({
			ok: false,
			error: "Opportunity not found.",
		});
		expect(admin.rows).toHaveLength(0);
	});
});
