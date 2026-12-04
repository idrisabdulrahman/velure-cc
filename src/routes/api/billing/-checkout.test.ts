import { afterEach, expect, it, vi } from "vitest";

/**
 * WP-4 / P1 — POST /api/billing/checkout.
 *
 * The route is the one place a read-only account can still cause a write, so
 * the test pins its trust boundary: identity only from the verified session,
 * the `(plan, period)` pair validated against the server catalog, the amount
 * only from the server, and no provider detail leaking into the response.
 */

const { createCheckout, identity, rateLimit, configured, ownEntitlement } =
	vi.hoisted(() => ({
		createCheckout: vi.fn(),
		identity: vi.fn(),
		rateLimit: vi.fn(),
		configured: vi.fn(),
		ownEntitlement: vi.fn(),
	}));

vi.mock("#/server/bachs-plans", () => ({
	createBachsPlanCheckout: createCheckout,
}));
vi.mock("#/server/bachs-invoices", () => ({ bachsConfig: configured }));
vi.mock("#/server/data/entitlements", () => ({
	getMyEntitlement: ownEntitlement,
}));
vi.mock("#/server/invoice-repository", () => ({
	getInvoiceUserContext: identity,
}));
vi.mock("#/server/http-security", () => ({
	consumeFixedWindowRateLimit: rateLimit,
	readRequestText: (request: Request) => request.text(),
}));
vi.mock("#/server/supabase", () => ({
	getSupabaseAdminClient: () => ({ rpc: vi.fn() }),
}));

import { handleBillingCheckout } from "./checkout";

function post(
	body: unknown,
	url = "https://app.example.com/api/billing/checkout",
) {
	return new Request(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

afterEach(() => {
	createCheckout.mockReset();
	identity.mockReset();
	rateLimit.mockReset();
	configured.mockReset();
	ownEntitlement.mockReset();
});

function ownedAccount() {
	ownEntitlement.mockResolvedValue({
		ownerId: "owner-1",
		status: "trial",
	});
}

it("requires a verified session and never trusts a body owner id", async () => {
	identity.mockResolvedValue(null);
	const response = await handleBillingCheckout({
		request: post({
			plan: "pro",
			period: "annual",
			owner_id: "someone-else",
		}),
	});
	expect(response.status).toBe(401);
	expect(createCheckout).not.toHaveBeenCalled();
});

it("rejects a period the server does not sell", async () => {
	identity.mockResolvedValue({ userId: "owner-1" });
	const response = await handleBillingCheckout({
		request: post({ plan: "pro", period: "weekly" }),
	});
	expect(response.status).toBe(400);
	expect(createCheckout).not.toHaveBeenCalled();
});

it("rejects a plan the server does not sell", async () => {
	identity.mockResolvedValue({ userId: "owner-1" });
	const response = await handleBillingCheckout({
		request: post({ plan: "growth", period: "monthly" }),
	});
	expect(response.status).toBe(400);
	await expect(response.json()).resolves.toMatchObject({
		error: expect.stringMatching(/plan/i),
	});
	expect(rateLimit).not.toHaveBeenCalled();
	expect(createCheckout).not.toHaveBeenCalled();
});

it("rejects a missing plan or period before any provider call", async () => {
	identity.mockResolvedValue({ userId: "owner-1" });
	const missingPlan = await handleBillingCheckout({
		request: post({ period: "monthly" }),
	});
	expect(missingPlan.status).toBe(400);
	const missingPeriod = await handleBillingCheckout({
		request: post({ plan: "starter" }),
	});
	expect(missingPeriod.status).toBe(400);
	expect(createCheckout).not.toHaveBeenCalled();
});

it("rate-limits by the verified account, not the request body", async () => {
	identity.mockResolvedValue({ userId: "owner-1" });
	rateLimit.mockResolvedValue(false);
	const response = await handleBillingCheckout({
		request: post({ plan: "pro", period: "monthly" }),
	});
	expect(response.status).toBe(429);
	expect(rateLimit).toHaveBeenCalledWith(
		expect.anything(),
		"billing-checkout",
		"owner-1",
		10,
		600,
	);
	expect(createCheckout).not.toHaveBeenCalled();
});

it("answers 409 when Bachs is not configured", async () => {
	identity.mockResolvedValue({ userId: "owner-1" });
	rateLimit.mockResolvedValue(true);
	configured.mockReturnValue(null);
	const response = await handleBillingCheckout({
		request: post({ plan: "pro", period: "monthly" }),
	});
	expect(response.status).toBe(409);
	expect(createCheckout).not.toHaveBeenCalled();
});

it("creates a checkout for each purchasable plan and period", async () => {
	identity.mockResolvedValue({ userId: "owner-1" });
	rateLimit.mockResolvedValue(true);
	configured.mockReturnValue({ origin: "https://app.example.com" });
	ownedAccount();
	createCheckout.mockResolvedValue("https://sandbox-checkout.bachs.io/c/abc");
	for (const plan of ["starter", "pro"] as const) {
		for (const period of ["monthly", "annual"] as const) {
			const response = await handleBillingCheckout({
				request: post({ plan, period }),
			});
			expect(response.status).toBe(200);
			expect(createCheckout).toHaveBeenCalledWith({
				ownerId: "owner-1",
				plan,
				period,
			});
			expect(await response.json()).toEqual({
				url: "https://sandbox-checkout.bachs.io/c/abc",
			});
			expect(response.headers.get("Cache-Control")).toBe("no-store");
		}
	}
	expect(createCheckout).toHaveBeenCalledTimes(4);
});

it("hides provider failures behind a retryable status", async () => {
	identity.mockResolvedValue({ userId: "owner-1" });
	rateLimit.mockResolvedValue(true);
	configured.mockReturnValue({ origin: "https://app.example.com" });
	ownedAccount();
	createCheckout.mockRejectedValue(new Error("Bachs checkout HTTP 502"));
	const response = await handleBillingCheckout({
		request: post({ plan: "pro", period: "monthly" }),
	});
	expect(response.status).toBe(503);
	expect(JSON.stringify(await response.json())).not.toContain("Bachs");
});

it("refuses to charge an account that owns no workspace", async () => {
	identity.mockResolvedValue({ userId: "member-1" });
	rateLimit.mockResolvedValue(true);
	configured.mockReturnValue({ origin: "https://app.example.com" });
	ownEntitlement.mockResolvedValue(null);
	const response = await handleBillingCheckout({
		request: post({ plan: "pro", period: "monthly" }),
	});
	expect(response.status).toBe(409);
	expect(createCheckout).not.toHaveBeenCalled();
});

it("rejects a non-JSON body before reading it", async () => {
	identity.mockResolvedValue({ userId: "owner-1" });
	const response = await handleBillingCheckout({
		request: new Request("https://app.example.com/api/billing/checkout", {
			method: "POST",
			headers: { "content-type": "text/plain" },
			body: '{"plan":"pro","period":"monthly"}',
		}),
	});
	expect(response.status).toBe(415);
	expect(createCheckout).not.toHaveBeenCalled();
});
