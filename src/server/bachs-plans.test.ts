import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseBachsEvent } from "./bachs-invoices";
import {
	createBachsPlanCheckout,
	isPlanPeriod,
	isSandboxPlanGrantOwner,
	PLAN_PERIOD_DAYS,
	PRO_PLAN,
	parseBachsPlanEvent,
	planAmount,
	planPeriodEnd,
} from "./bachs-plans";

/**
 * WP-4 — the one-time NGN Pro purchase.
 *
 * Two trust boundaries:
 *   * `createBachsPlanCheckout` builds the raw-amount checkout and must carry
 *     the owner id + precomputed `period_end` in `metadata`, because
 *     `checkout.completed` is the only event that returns metadata and the
 *     fulfilment must be replay-safe from what the browser-initiated order
 *     already decided;
 *   * `parseBachsPlanEvent` is the strict inverse, and the invoice parser must
 *     refuse plan events so a plan can never settle an invoice.
 */

const NOW = Date.parse("2026-11-27T09:00:00.000Z");

function sandboxEnv(extra: Record<string, string> = {}) {
	for (const [key, value] of Object.entries({
		BACHS_API_KEY: "sk_sandbox_test",
		BACHS_WEBHOOK_SECRET: "whsec_test",
		BACHS_SANDBOX_WORKSPACE_ID: "ws-1",
		BACHS_SANDBOX_ACCOUNT_ID: "acct_sellerA",
		BACHS_SANDBOX_PRODUCT_ID: "prod_1",
		BACHS_SANDBOX_RETURN_ORIGIN: "https://app.example.com",
		...extra,
	})) {
		process.env[key] = value;
	}
}

describe("plan pricing", () => {
	it("keeps the annual price at a real 20% saving over twelve months", () => {
		expect(PRO_PLAN.annualMonthly * 12).toBe(PRO_PLAN.annual);
		expect(
			Math.round((1 - PRO_PLAN.annual / (PRO_PLAN.monthly * 12)) * 100),
		).toBe(PRO_PLAN.savingPercent);
	});

	it("maps a period to its amount and end instant", () => {
		expect(isPlanPeriod("annual")).toBe(true);
		expect(isPlanPeriod("monthly")).toBe(true);
		expect(isPlanPeriod("weekly")).toBe(false);
		expect(planAmount("monthly")).toBe(12_000);
		expect(planAmount("annual")).toBe(115_200);
		expect(Date.parse(planPeriodEnd("annual", NOW)) - NOW).toBe(
			PLAN_PERIOD_DAYS.annual * 24 * 60 * 60 * 1000,
		);
	});
});

describe("createBachsPlanCheckout", () => {
	beforeEach(() => {
		sandboxEnv();
	});
	afterEach(() => {
		for (const key of [
			"BACHS_API_KEY",
			"BACHS_WEBHOOK_SECRET",
			"BACHS_SANDBOX_WORKSPACE_ID",
			"BACHS_SANDBOX_ACCOUNT_ID",
			"BACHS_SANDBOX_PRODUCT_ID",
			"BACHS_SANDBOX_RETURN_ORIGIN",
			"BACHS_LIVE_API_KEY",
		]) {
			delete process.env[key];
		}
		vi.restoreAllMocks();
	});

	it("returns null when no Bachs environment is configured", async () => {
		delete process.env.BACHS_SANDBOX_WORKSPACE_ID;
		expect(
			await createBachsPlanCheckout({ ownerId: "owner-1", period: "annual" }),
		).toBeNull();
	});

	it("posts a raw NGN amount with replay-safe metadata and returns the URL", async () => {
		const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
			const body = JSON.parse(String(init.body));
			expect(body.pricing).toEqual({ currency: "NGN", amount: "115200.00" });
			expect(body.payment_method_types).toEqual([
				"NGN_CARD",
				"NGN_BANK_TRANSFER",
			]);
			expect(body.metadata).toMatchObject({
				kind: "plan",
				owner_id: "owner-1",
				plan: "pro",
				period: "annual",
			});
			expect(typeof body.metadata.period_end).toBe("string");
			expect(Date.parse(body.metadata.period_end)).toBeGreaterThan(Date.now());
			expect(body.success_url).toBe(
				"https://app.example.com/settings?billing=return",
			);
			return new Response(
				JSON.stringify({
					checkout_id: "chk_plan1",
					checkout_url: "https://sandbox-checkout.bachs.io/c/abc",
					expires_at: new Date(Date.now() + 600_000).toISOString(),
				}),
				{ status: 200 },
			);
		});
		vi.stubGlobal("fetch", fetchMock);

		const url = await createBachsPlanCheckout({
			ownerId: "owner-1",
			period: "annual",
		});
		expect(url).toBe("https://sandbox-checkout.bachs.io/c/abc");
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe("parseBachsPlanEvent", () => {
	const periodEnd = new Date(NOW + 30 * 24 * 60 * 60 * 1000).toISOString();
	const event = {
		type: "checkout.completed",
		organization_id: "acct_sellerA",
		data: {
			checkout_id: "chk_planA",
			status: "completed",
			mode: "payment",
			payment_status: "paid",
			metadata: {
				kind: "plan",
				owner_id: "owner-1",
				plan: "pro",
				period: "monthly",
				period_end: periodEnd,
			},
			charge: {
				id: "ch_planA",
				amount: "12000.00",
				currency: "NGN",
				status: "succeeded",
			},
		},
	};

	it("extracts the exact owner, plan and precomputed end from a paid checkout", () => {
		expect(parseBachsPlanEvent(event, NOW)).toEqual({
			ownerId: "owner-1",
			plan: "pro",
			period: "monthly",
			paidUntil: periodEnd,
			checkoutId: "chk_planA",
			amount: 12_000,
		});
	});

	it("rejects every missing or mismatched identity field", () => {
		const withData = (data: Record<string, unknown>) =>
			parseBachsPlanEvent({ ...event, data }, NOW);
		expect(
			withData({
				...event.data,
				metadata: { ...event.data.metadata, kind: "invoice" },
			}),
		).toBeNull();
		expect(
			withData({
				...event.data,
				metadata: { ...event.data.metadata, owner_id: "" },
			}),
		).toBeNull();
		expect(
			withData({
				...event.data,
				metadata: { ...event.data.metadata, plan: "starter" },
			}),
		).toBeNull();
		expect(
			withData({
				...event.data,
				metadata: { ...event.data.metadata, period: "weekly" },
			}),
		).toBeNull();
		expect(
			withData({
				...event.data,
				metadata: { ...event.data.metadata, period_end: "not-a-date" },
			}),
		).toBeNull();
		expect(
			parseBachsPlanEvent({ ...event, type: "collection.succeeded" }, NOW),
		).toBeNull();
		expect(parseBachsPlanEvent(null, NOW)).toBeNull();
	});

	it("rejects a checkout that is not fully paid, or a stale period", () => {
		const withData = (data: Record<string, unknown>) =>
			parseBachsPlanEvent({ ...event, data }, NOW);
		expect(withData({ ...event.data, status: "pending" })).toBeNull();
		expect(withData({ ...event.data, mode: "subscription" })).toBeNull();
		expect(withData({ ...event.data, payment_status: "unpaid" })).toBeNull();
		expect(
			withData({
				...event.data,
				metadata: {
					...event.data.metadata,
					period_end: "2020-01-01T00:00:00.000Z",
				},
			}),
		).toBeNull();
	});

	it("rejects a metadata period longer than the period that was paid for", () => {
		// metadata is server-set, but it is still provider-echoed: a corrupt or
		// hostile echo must not grant more than one purchased period.
		const twoYears = new Date(NOW + 730 * 24 * 60 * 60 * 1000).toISOString();
		expect(
			parseBachsPlanEvent(
				{
					...event,
					data: {
						...event.data,
						metadata: { ...event.data.metadata, period_end: twoYears },
					},
				},
				NOW,
			),
		).toBeNull();
	});

	it("only grants when the event names this app's own Bachs account", () => {
		expect(parseBachsPlanEvent(event, NOW, "acct_sellerA")).toMatchObject({
			ownerId: "owner-1",
		});
		expect(parseBachsPlanEvent(event, NOW, "acct_someone_else")).toBeNull();
	});

	it("rejects a reference, currency or amount that does not match the plan", () => {
		const withCharge = (charge: Record<string, unknown>) =>
			parseBachsPlanEvent({ ...event, data: { ...event.data, charge } }, NOW);
		expect(withCharge({ ...event.data.charge, status: "failed" })).toBeNull();
		expect(withCharge({ ...event.data.charge, currency: "USD" })).toBeNull();
		expect(withCharge({ ...event.data.charge, amount: "100.00" })).toBeNull();
		expect(
			parseBachsPlanEvent(
				{ ...event, data: { ...event.data, checkout_id: "cs_planA" } },
				NOW,
			),
		).toBeNull();
	});
});

describe("invoice/plan event separation", () => {
	it("never lets a plan checkout settle an invoice", () => {
		expect(
			parseBachsEvent({
				type: "checkout.completed",
				organization_id: "acct_sellerA",
				data: {
					checkout_id: "chk_planA",
					status: "completed",
					mode: "payment",
					payment_status: "paid",
					metadata: { kind: "plan" },
					charge: {
						id: "ch_planA",
						amount: "12000.00",
						currency: "NGN",
						status: "succeeded",
					},
				},
			}),
		).toBeNull();
	});
});

describe("sandbox plan grant allowlist", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("is fail-closed when the allowlist is unset or empty", () => {
		expect(isSandboxPlanGrantOwner("owner-1")).toBe(false);
		vi.stubEnv("BACHS_SANDBOX_PLAN_OWNERS", "  ,  ");
		expect(isSandboxPlanGrantOwner("owner-1")).toBe(false);
	});

	it("matches only the exact owner ids in the comma-separated list", () => {
		vi.stubEnv("BACHS_SANDBOX_PLAN_OWNERS", "owner-1, owner-2");
		expect(isSandboxPlanGrantOwner("owner-1")).toBe(true);
		expect(isSandboxPlanGrantOwner("owner-2")).toBe(true);
		expect(isSandboxPlanGrantOwner("owner-")).toBe(false);
		expect(isSandboxPlanGrantOwner("owner-1-extra")).toBe(false);
	});
});
