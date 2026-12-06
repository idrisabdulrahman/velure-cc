import { describe, expect, it } from "vitest";
import { getPublicByToken, mintInvoiceToken } from "./invoices";
import { createFakeSupabase, type FakeTables } from "./testing/fake-db";

/**
 * M2 — never hostage. The gate is on CREATING a delivery, never on keeping an
 * issued document alive. `getPublicByToken` (behind `/i/:token` and
 * `/api/invoice/public/:token`) and the token download must serve an existing
 * token at every tier, including after a lapse. A token-less (Free-created)
 * invoice has no public page until a delivery mints one.
 */

const OWNER = "owner-1";
const WS = "ws-1";

function invoiceRow(overrides: Record<string, unknown> = {}) {
	return {
		id: "inv-1",
		workspace_id: WS,
		user_id: OWNER,
		token: "live-token",
		token_revoked_at: null,
		document_type: "standard",
		invoice_number: "INV-2026-0001",
		customer_name: "Acme Ltd",
		currency: "NGN",
		invoice_type: "one-time",
		invoice_size: "A4",
		date_format: "ng",
		issue_date: "2026-12-01",
		due_date: "2099-12-31",
		status: "unpaid",
		payment_amount: 0,
		delivered_at: "2026-12-01T00:00:00.000Z",
		canceled_at: null,
		deleted_at: null,
		finalized_at: "2026-12-01T00:00:00.000Z",
		line_items: [{ id: "li-1", name: "Service", quantity: 1, price: 100 }],
		compliance: { netPayable: 100 },
		fiscalization: null,
		reminder: { enabled: true, paused: false, stage: "none" },
		sync: null,
		lifecycle: { sentAt: 1 },
		created_at: "2026-12-01T00:00:00.000Z",
		updated_at: "2026-12-01T00:00:00.000Z",
		...overrides,
	};
}

function tables(entitlement: Record<string, unknown>): FakeTables {
	return {
		workspaces: [{ id: WS, owner_id: OWNER }],
		account_entitlements: [entitlement],
		invoices: [invoiceRow()],
	};
}

describe("M2 — an issued public token survives every tier", () => {
	it.each([
		[
			"a lapsed Free owner",
			{ status: "expired", plan: null, paid_until: null },
		],
		["a live trial owner", { status: "trial", plan: null }],
		["an active Free owner", { status: "active", plan: "free" }],
	])("serves the token for %s", async (_label, entitlement) => {
		const { client } = createFakeSupabase(
			tables({
				owner_id: OWNER,
				trial_started_at: null,
				trial_ends_at: "2026-12-20T00:00:00.000Z",
				paid_until: "2026-12-20T00:00:00.000Z",
				...entitlement,
			}),
		);

		const invoice = await getPublicByToken(client, "live-token");

		expect(invoice?.token).toBe("live-token");
		expect(invoice?.invoiceNumber).toBe("INV-2026-0001");
	});

	it("does not serve a token-less invoice created on a non-delivering plan", async () => {
		const seed: FakeTables = {
			workspaces: [{ id: WS, owner_id: OWNER }],
			account_entitlements: [{ owner_id: OWNER, status: "trial", plan: null }],
			invoices: [
				invoiceRow({ token: null, delivered_at: null, lifecycle: {} }),
			],
		};
		const { client } = createFakeSupabase(seed);

		await expect(getPublicByToken(client, "")).resolves.toBeNull();
		await expect(getPublicByToken(client, "anything")).resolves.toBeNull();
	});
});

function proEntitlement(overrides: Record<string, unknown> = {}) {
	return {
		owner_id: OWNER,
		status: "active",
		plan: "pro",
		paid_until: "2099-01-01T00:00:00.000Z",
		trial_ends_at: null,
		...overrides,
	};
}

describe("mintInvoiceToken (M2-2)", () => {
	it("mints once for a delivery-capable owner, then returns the stored token", async () => {
		const seed = {
			workspaces: [{ id: WS, owner_id: OWNER }],
			account_entitlements: [proEntitlement()],
			invoices: [
				invoiceRow({ token: null, delivered_at: null, lifecycle: {} }),
			],
		};
		const { client } = createFakeSupabase(seed);

		const first = await mintInvoiceToken(client, WS, "inv-1");
		expect(first).toMatch(/^pub-[0-9a-f-]{36}$/);
		expect(seed.invoices?.[0]?.token).toBe(first);

		const second = await mintInvoiceToken(client, WS, "inv-1");
		expect(second).toBe(first);
	});

	it("mints an ISSUED token-less row for a delivery-capable owner (off-app send repair)", async () => {
		const seed = {
			workspaces: [{ id: WS, owner_id: OWNER }],
			account_entitlements: [proEntitlement()],
			invoices: [
				invoiceRow({
					token: null,
					status: "unpaid",
					delivered_at: "2026-12-01T00:00:00.000Z",
					lifecycle: { sentAt: 1 },
				}),
			],
		};
		const { client } = createFakeSupabase(seed);

		const token = await mintInvoiceToken(client, WS, "inv-1");

		expect(token).toMatch(/^pub-[0-9a-f-]{36}$/);
		expect(seed.invoices?.[0]?.token).toBe(token);
	});

	it("refuses an issued token-less row for a non-delivering owner with a stable code", async () => {
		const seed = {
			workspaces: [{ id: WS, owner_id: OWNER }],
			invoices: [
				invoiceRow({
					token: null,
					status: "unpaid",
					delivered_at: "2026-12-01T00:00:00.000Z",
					lifecycle: { sentAt: 1 },
				}),
			],
		};
		const { client } = createFakeSupabase(seed);

		await expect(mintInvoiceToken(client, WS, "inv-1")).rejects.toMatchObject({
			code: "CAPABILITY_REQUIRED",
		});
		expect(seed.invoices?.[0]?.token).toBeNull();
	});

	it("reuses a live token byte-for-byte and never re-mints it", async () => {
		const seed: FakeTables = {
			workspaces: [{ id: WS, owner_id: OWNER }],
			account_entitlements: [proEntitlement()],
			invoices: [invoiceRow({ token: "live-token", token_revoked_at: null })],
		};
		const { client } = createFakeSupabase(seed);

		const token = await mintInvoiceToken(client, WS, "inv-1");

		expect(token).toBe("live-token");
		expect(seed.invoices?.[0]?.token).toBe("live-token");
		expect(seed.invoices?.[0]?.token_revoked_at).toBeNull();
	});

	it("treats a REVOKED token as absent and mints a fresh live token", async () => {
		const seed: FakeTables = {
			workspaces: [{ id: WS, owner_id: OWNER }],
			account_entitlements: [proEntitlement()],
			invoices: [
				invoiceRow({
					token: "revoked-token",
					token_revoked_at: "2026-12-02T00:00:00.000Z",
				}),
			],
		};
		const { client } = createFakeSupabase(seed);

		const token = await mintInvoiceToken(client, WS, "inv-1");

		// The stored dead link is never handed back; the fresh mint clears the
		// revoked marker.
		expect(token).toMatch(/^pub-[0-9a-f-]{36}$/);
		expect(token).not.toBe("revoked-token");
		expect(seed.invoices?.[0]?.token).toBe(token);
		expect(seed.invoices?.[0]?.token_revoked_at).toBeNull();
	});

	it("L1 defense in depth: fails when a stale RPC returns the stored-but-revoked token", async () => {
		const seed: FakeTables = {
			workspaces: [{ id: WS, owner_id: OWNER }],
			account_entitlements: [proEntitlement()],
			invoices: [
				invoiceRow({
					token: "revoked-token",
					token_revoked_at: "2026-12-02T00:00:00.000Z",
				}),
			],
		};
		const { client } = createFakeSupabase(seed);
		// A stale/older RPC that hands back the exact stored-but-revoked value
		// instead of minting a fresh one. The app must refuse it so a revoked
		// link is never emailed.
		const staleClient = {
			...client,
			rpc: async () => ({ data: "revoked-token", error: null }),
		};

		await expect(
			mintInvoiceToken(staleClient as never, WS, "inv-1"),
		).rejects.toMatchObject({ code: "TOKEN_MINT_FAILED" });
		expect(seed.invoices?.[0]?.token).toBe("revoked-token");
	});
});
