import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * H1 — the `markInvoiceSent` role mirror and its mint error handling.
 *
 * The audit found `markInvoiceSent` swallowed every mint error (`catch {}`).
 * Only the expected capability refusal (a Free/lapsed owner recording an
 * off-app send) may be swallowed; anything else must surface. It also pins the
 * app-layer role mirror: a read-only `viewer` is refused before the RPC (the
 * SQL function is the enforcement; this is the UI-facing refusal).
 */

vi.mock("#/server/data/audit-client", () => ({
	recordInvoiceAudit: vi.fn(async () => {}),
}));

import { InvoiceTokenMintError } from "#/lib/invoice-token-error";
import { markInvoiceSent } from "./invoices";
import { createFakeSupabase, type FakeTables } from "./testing/fake-db";
import type { Supabase } from "./workspaces";

const OWNER = "user-a";
const VIEWER = "user-v";
const WS = "ws-a";
const CLIENT = "client-a";
const DRAFT = "inv-a-draft";

function invoiceRow(overrides: Record<string, unknown> = {}) {
	return {
		id: DRAFT,
		workspace_id: WS,
		user_id: OWNER,
		token: null,
		token_revoked_at: null,
		document_type: "standard",
		invoice_number: "INV-2026-0001",
		customer_id: CLIENT,
		customer_name: "Acme Ltd",
		currency: "NGN",
		invoice_type: "one-time",
		invoice_size: "A4",
		date_format: "ng",
		payment_terms_days: 14,
		template: "Default",
		issue_date: "2026-01-01",
		due_date: "2099-02-01",
		status: "draft",
		payment_amount: 0,
		delivered_at: null,
		canceled_at: null,
		paid_at: null,
		payment_reference: null,
		finalized_at: null,
		scheduled_at: null,
		schedule_version: null,
		line_items: [
			{
				id: "li-1",
				name: "Item",
				quantity: 1,
				price: 100,
				unit: "unit",
				vatCategory: "standard",
				classificationCode: "GOOD-01",
			},
		],
		compliance: { buyer: { email: "buyer@example.test" } },
		fiscalization: null,
		reminder: { enabled: true, paused: false, stage: "none" },
		sync: null,
		lifecycle: {},
		notes: null,
		internal_notes: null,
		deleted_at: null,
		created_at: "2026-01-01T00:00:00.000Z",
		updated_at: "2026-01-02T00:00:00.000Z",
		...overrides,
	};
}

function seed(): FakeTables {
	return {
		workspaces: [{ id: WS, owner_id: OWNER, name: "Alpha" }],
		active_workspaces: [
			{ user_id: OWNER, workspace_id: WS },
			{ user_id: VIEWER, workspace_id: WS },
		],
		workspace_members: [
			{ workspace_id: WS, user_id: OWNER, role: "owner" },
			{ workspace_id: WS, user_id: VIEWER, role: "viewer" },
		],
		clients: [
			{
				id: CLIENT,
				workspace_id: WS,
				owner_id: OWNER,
				name: "Acme Ltd",
				email: "billing@acme.test",
				contact: { email: "billing@acme.test" },
				buyer_profile_status: "complete",
				buyer_profile_issues: [],
				status: "active",
			},
		],
		invoices: [invoiceRow()],
		// No account_entitlements row: the owner cannot deliver, so the mint is
		// refused with the capability code and is the one error that is swallowed.
	};
}

let tables: FakeTables;
let client: Supabase;

function row() {
	return tables.invoices?.find((entry) => entry.id === DRAFT);
}

beforeEach(() => {
	tables = seed();
	client = createFakeSupabase(tables).client;
});

describe("markInvoiceSent — role mirror (H1)", () => {
	it("refuses a read-only viewer before the mint", async () => {
		await expect(markInvoiceSent(client, VIEWER, DRAFT)).rejects.toThrow(
			/read-only/,
		);
		// The declaration was not recorded: the row stays a token-less draft.
		expect(row()?.delivered_at).toBeNull();
	});
});

describe("markInvoiceSent — mint error handling (H1)", () => {
	it("records the send without a link when the owner cannot deliver", async () => {
		await expect(markInvoiceSent(client, OWNER, DRAFT)).resolves.toEqual({
			ok: true,
		});
		expect(row()?.delivered_at).toEqual(expect.any(String));
		expect(row()?.token).toBeNull();
	});

	it("rethrows a non-capability mint failure instead of swallowing it", async () => {
		const failing = {
			...client,
			rpc: async (name: string, args: Record<string, unknown>) => {
				if (name === "mint_invoice_token") {
					return {
						data: null,
						error: { code: "XX000", message: "connection reset" },
					};
				}
				return client.rpc(name as never, args as never);
			},
		} as unknown as Supabase;

		const error = await markInvoiceSent(failing, OWNER, DRAFT).catch(
			(caught: unknown) => caught,
		);
		expect(error).toBeInstanceOf(InvoiceTokenMintError);
		expect(error).toMatchObject({ code: "TOKEN_MINT_FAILED" });
		// The send was not recorded: the caller must retry rather than lose the
		// link silently.
		expect(row()?.delivered_at).toBeNull();
	});
});
