import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { handle } from "./webhook";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
const { notifySettled } = vi.hoisted(() => ({ notifySettled: vi.fn() }));
const { notifyPlan } = vi.hoisted(() => ({ notifyPlan: vi.fn() }));
vi.mock("#/server/supabase", () => ({
	getSupabaseAdminClient: () => ({ rpc }),
}));
vi.mock("#/server/payment-notifications", () => ({
	notifySellerPaymentSettled: notifySettled,
}));
vi.mock("#/server/plan-notifications", () => ({
	notifyPlanActivated: notifyPlan,
}));
afterEach(() => {
	vi.unstubAllEnvs();
	rpc.mockReset();
	notifySettled.mockReset();
	notifyPlan.mockReset();
});

function deliveryOf(secret: string, event: unknown) {
	const body = JSON.stringify(event);
	const time = Math.floor(Date.now() / 1000);
	const signature = createHmac("sha256", secret)
		.update(`${time}.${body}`)
		.digest("hex");
	return new Request("https://staging.example.com/api/payments/bachs/webhook", {
		method: "POST",
		body,
		headers: { "X-Bachs-Signature-V2": `t=${time},v1=${signature}` },
	});
}

function delivery(secret: string) {
	return deliveryOf(secret, {
		type: "checkout.completed",
		organization_id: "acct_sellerA",
		data: {
			checkout_id: "chk_invoiceA",
			status: "completed",
			mode: "payment",
			payment_status: "paid",
			charge: {
				id: "ch_invoiceA",
				amount: "10000.00",
				currency: "NGN",
				status: "succeeded",
			},
		},
	});
}

const collectionSucceeded = {
	type: "collection.succeeded",
	organization_id: "acct_sellerA",
	data: {
		charge_id: "ch_invoiceA",
		checkout_id: "chk_invoiceA",
		status: "SUCCEEDED",
		amount: "10000.00",
		currency: "NGN",
	},
};

const checkoutExpired = {
	type: "checkout.expired",
	organization_id: "acct_sellerA",
	data: {
		checkout_id: "chk_invoiceA",
		status: "expired",
		mode: "payment",
		payment_status: null,
		amount: "10000.00",
		currency: "NGN",
		charge: null,
	},
};

it("rejects a forged payment before touching the ledger", async () => {
	vi.stubEnv("BACHS_WEBHOOK_SECRET", "sandbox-secret");
	expect((await handle({ request: delivery("wrong-secret") })).status).toBe(
		401,
	);
	expect(rpc).not.toHaveBeenCalled();
});

it("fails closed when sandbox and live secrets are configured at once", async () => {
	vi.stubEnv("BACHS_WEBHOOK_SECRET", "sandbox-secret");
	vi.stubEnv("BACHS_LIVE_WEBHOOK_SECRET", "live-secret");
	expect((await handle({ request: delivery("sandbox-secret") })).status).toBe(
		404,
	);
	expect(rpc).not.toHaveBeenCalled();
});

it("passes the verified seller and checkout to the atomic confirmation function", async () => {
	vi.stubEnv("BACHS_WEBHOOK_SECRET", "sandbox-secret");
	rpc.mockResolvedValue({ data: { ok: true, duplicate: true }, error: null });
	expect((await handle({ request: delivery("sandbox-secret") })).status).toBe(
		200,
	);
	expect(rpc).toHaveBeenCalledWith(
		"confirm_bachs_payment",
		expect.objectContaining({
			input_account: "acct_sellerA",
			input_reference: "chk_invoiceA",
			input_amount: 10000,
		}),
	);
});

it("returns a retryable status on a database failure", async () => {
	vi.stubEnv("BACHS_WEBHOOK_SECRET", "sandbox-secret");
	rpc.mockResolvedValue({ data: null, error: { message: "unavailable" } });
	expect((await handle({ request: delivery("sandbox-secret") })).status).toBe(
		503,
	);
});

it("notifies the seller once a payment settles for real", async () => {
	vi.stubEnv("BACHS_WEBHOOK_SECRET", "sandbox-secret");
	rpc.mockResolvedValue({
		data: { ok: true, duplicate: false, paid: true, reference: "chk_invoiceA" },
		error: null,
	});
	expect((await handle({ request: delivery("sandbox-secret") })).status).toBe(
		200,
	);
	expect(notifySettled).toHaveBeenCalledWith({
		reference: "chk_invoiceA",
		amount: 10000,
		currency: "NGN",
		paidInFull: true,
	});
});

it("does not notify on a replayed (duplicate) webhook", async () => {
	vi.stubEnv("BACHS_WEBHOOK_SECRET", "sandbox-secret");
	rpc.mockResolvedValue({ data: { ok: true, duplicate: true }, error: null });
	await handle({ request: delivery("sandbox-secret") });
	expect(notifySettled).not.toHaveBeenCalled();
});

it("settles the matching invoice from a signed collection.succeeded", async () => {
	vi.stubEnv("BACHS_WEBHOOK_SECRET", "sandbox-secret");
	rpc.mockResolvedValue({
		data: { ok: true, duplicate: false, paid: true },
		error: null,
	});
	const response = await handle({
		request: deliveryOf("sandbox-secret", collectionSucceeded),
	});
	expect(response.status).toBe(200);
	expect(rpc).toHaveBeenCalledWith(
		"confirm_bachs_payment",
		expect.objectContaining({
			input_account: "acct_sellerA",
			input_reference: "chk_invoiceA",
			input_amount: 10000,
			input_currency: "NGN",
			input_provider_payment_id: "ch_invoiceA",
			input_event_type: "collection.succeeded",
			input_provider_status: "SUCCEEDED",
		}),
	);
	expect(notifySettled).toHaveBeenCalledTimes(1);
});

it("records an expired checkout without settling or notifying", async () => {
	vi.stubEnv("BACHS_WEBHOOK_SECRET", "sandbox-secret");
	rpc.mockResolvedValue({ data: { ok: true }, error: null });
	const response = await handle({
		request: deliveryOf("sandbox-secret", checkoutExpired),
	});
	expect(response.status).toBe(200);
	expect(rpc).toHaveBeenCalledWith("record_bachs_payment_outcome", {
		input_reference: "chk_invoiceA",
		input_account: "acct_sellerA",
		input_event_type: "checkout.expired",
		input_provider_status: "expired",
		input_outcome: "expired",
		input_reason: undefined,
		input_provider_payment_id: undefined,
		input_raw_event: checkoutExpired,
	});
	expect(notifySettled).not.toHaveBeenCalled();
});

it("leaves the invoice untouched when a lifecycle write fails", async () => {
	vi.stubEnv("BACHS_WEBHOOK_SECRET", "sandbox-secret");
	rpc.mockResolvedValue({ data: null, error: { message: "unavailable" } });
	const response = await handle({
		request: deliveryOf("sandbox-secret", checkoutExpired),
	});
	expect(response.status).toBe(503);
	expect(notifySettled).not.toHaveBeenCalled();
	expect(notifyPlan).not.toHaveBeenCalled();
});

const planCheckout = {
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
			period: "annual",
			period_end: new Date(
				Date.now() + 365 * 24 * 60 * 60 * 1000,
			).toISOString(),
		},
		charge: {
			id: "ch_planA",
			amount: "134400.00",
			currency: "NGN",
			status: "succeeded",
		},
	},
};

it("grants the plan from a signed checkout.completed, never the invoice ledger", async () => {
	vi.stubEnv("BACHS_LIVE_WEBHOOK_SECRET", "live-secret");
	stubLiveEnv();
	rpc.mockResolvedValue({
		data: {
			owner_id: "owner-1",
			status: "active",
			plan: "pro",
			paid_until: planCheckout.data.metadata.period_end,
		},
		error: null,
	});
	const response = await handle({
		request: deliveryOf("live-secret", planCheckout),
	});
	expect(response.status).toBe(200);
	expect(rpc).toHaveBeenCalledWith("grant_plan_entitlement", {
		p_owner_id: "owner-1",
		p_plan: "pro",
		p_paid_until: planCheckout.data.metadata.period_end,
	});
	expect(rpc).not.toHaveBeenCalledWith(
		"confirm_bachs_payment",
		expect.anything(),
	);
	expect(notifySettled).not.toHaveBeenCalled();
});

const starterCheckout = {
	type: "checkout.completed",
	organization_id: "acct_sellerA",
	data: {
		checkout_id: "chk_starterA",
		status: "completed",
		mode: "payment",
		payment_status: "paid",
		metadata: {
			kind: "plan",
			owner_id: "owner-2",
			plan: "starter",
			period: "monthly",
			period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
		},
		charge: {
			id: "ch_starterA",
			amount: "6000.00",
			currency: "NGN",
			status: "succeeded",
		},
	},
};

it("grants Starter from a signed checkout, never Pro", async () => {
	vi.stubEnv("BACHS_LIVE_WEBHOOK_SECRET", "live-secret");
	stubLiveEnv();
	rpc.mockResolvedValue({
		data: {
			owner_id: "owner-2",
			status: "active",
			plan: "starter",
			paid_until: starterCheckout.data.metadata.period_end,
		},
		error: null,
	});
	const response = await handle({
		request: deliveryOf("live-secret", starterCheckout),
	});
	expect(response.status).toBe(200);
	expect(rpc).toHaveBeenCalledWith("grant_plan_entitlement", {
		p_owner_id: "owner-2",
		p_plan: "starter",
		p_paid_until: starterCheckout.data.metadata.period_end,
	});
	expect(notifyPlan).toHaveBeenCalledWith(
		expect.objectContaining({
			plan: "starter",
			period: "monthly",
			amount: 6000,
		}),
	);
});

it("asks Bachs to redeliver when plan fulfilment fails", async () => {
	vi.stubEnv("BACHS_LIVE_WEBHOOK_SECRET", "live-secret");
	stubLiveEnv();
	rpc.mockResolvedValue({ data: null, error: { message: "unavailable" } });
	const response = await handle({
		request: deliveryOf("live-secret", planCheckout),
	});
	expect(response.status).toBe(503);
	expect(notifySettled).not.toHaveBeenCalled();
	expect(notifyPlan).not.toHaveBeenCalled();
});

it("never grants a real entitlement from a sandbox checkout", async () => {
	vi.stubEnv("BACHS_WEBHOOK_SECRET", "sandbox-secret");
	const response = await handle({
		request: deliveryOf("sandbox-secret", planCheckout),
	});
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({ received: true, plan: false });
	expect(rpc).not.toHaveBeenCalled();
	expect(notifyPlan).not.toHaveBeenCalled();
});

it("grants a sandbox checkout only for an allowlisted test owner", async () => {
	vi.stubEnv("BACHS_WEBHOOK_SECRET", "sandbox-secret");
	vi.stubEnv("BACHS_SANDBOX_PLAN_OWNERS", "owner-1, owner-2");
	stubSandboxEnv();
	rpc.mockResolvedValue({
		data: {
			owner_id: "owner-1",
			status: "active",
			plan: "pro",
			paid_until: planCheckout.data.metadata.period_end,
		},
		error: null,
	});
	const response = await handle({
		request: deliveryOf("sandbox-secret", planCheckout),
	});
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({ received: true, plan: true });
	expect(rpc).toHaveBeenCalledWith("grant_plan_entitlement", {
		p_owner_id: "owner-1",
		p_plan: "pro",
		p_paid_until: planCheckout.data.metadata.period_end,
	});
});

it("refuses a sandbox grant for an owner outside the allowlist", async () => {
	vi.stubEnv("BACHS_WEBHOOK_SECRET", "sandbox-secret");
	vi.stubEnv("BACHS_SANDBOX_PLAN_OWNERS", "owner-9");
	stubSandboxEnv();
	const response = await handle({
		request: deliveryOf("sandbox-secret", planCheckout),
	});
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({ received: true, plan: false });
	expect(rpc).not.toHaveBeenCalled();
	expect(notifyPlan).not.toHaveBeenCalled();
});

it("acknowledges, but never silently drops, a paid plan event the parser rejects", async () => {
	// A live, signed `checkout.completed` whose period already lapsed (link left
	// open past expiry). The invoice parser ignores plan metadata by design, so
	// without the explicit branch this paid event would vanish with a 200.
	vi.stubEnv("BACHS_LIVE_WEBHOOK_SECRET", "live-secret");
	const stale = {
		...planCheckout,
		data: {
			...planCheckout.data,
			metadata: {
				...planCheckout.data.metadata,
				period_end: new Date(Date.now() - 60_000).toISOString(),
			},
		},
	};
	const response = await handle({ request: deliveryOf("live-secret", stale) });
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({
		received: true,
		plan: false,
		reason: "unrecognised_plan_event",
	});
	expect(rpc).not.toHaveBeenCalled();
});

const liveEnv = {
	BACHS_LIVE_API_KEY: "sk_live_key",
	BACHS_LIVE_WORKSPACE_ID: "workspace-a",
	BACHS_LIVE_ACCOUNT_ID: "acct_sellerA",
	BACHS_LIVE_PRODUCT_ID: "prod_a",
	BACHS_LIVE_RETURN_ORIGIN: "https://invoicly.cv",
};

function stubLiveEnv() {
	for (const [key, value] of Object.entries(liveEnv)) vi.stubEnv(key, value);
}

const sandboxEnv = {
	BACHS_API_KEY: "sk_sandbox_key",
	BACHS_SANDBOX_WORKSPACE_ID: "workspace-a",
	BACHS_SANDBOX_ACCOUNT_ID: "acct_sellerA",
	BACHS_SANDBOX_PRODUCT_ID: "prod_a",
	BACHS_SANDBOX_RETURN_ORIGIN: "https://invoicly.cv",
};

function stubSandboxEnv() {
	for (const [key, value] of Object.entries(sandboxEnv)) vi.stubEnv(key, value);
}

it("grants a live plan bound to the deployment's own Bachs account", async () => {
	vi.stubEnv("BACHS_LIVE_WEBHOOK_SECRET", "live-secret");
	stubLiveEnv();
	rpc.mockResolvedValue({
		data: {
			owner_id: "owner-1",
			status: "active",
			plan: "pro",
			paid_until: planCheckout.data.metadata.period_end,
		},
		error: null,
	});
	const response = await handle({
		request: deliveryOf("live-secret", planCheckout),
	});
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({ received: true, plan: true });
	expect(rpc).toHaveBeenCalledWith(
		"grant_plan_entitlement",
		expect.objectContaining({ p_owner_id: "owner-1", p_plan: "pro" }),
	);
	expect(notifyPlan).toHaveBeenCalledWith({
		ownerId: "owner-1",
		checkoutId: "chk_planA",
		plan: "pro",
		period: "annual",
		amount: 134_400,
		paidUntil: planCheckout.data.metadata.period_end,
	});
});

it("fails closed when the live secret is set but no live account is configured", async () => {
	// Only the webhook secret is present, so `bachsConfig()` is null and the
	// parser cannot bind the event to an account. It must not grant.
	vi.stubEnv("BACHS_LIVE_WEBHOOK_SECRET", "live-secret");
	const response = await handle({
		request: deliveryOf("live-secret", planCheckout),
	});
	expect(response.status).toBe(503);
	expect(rpc).not.toHaveBeenCalledWith(
		"grant_plan_entitlement",
		expect.anything(),
	);
});

it("rejects a signed live event that names another Bachs account", async () => {
	vi.stubEnv("BACHS_LIVE_WEBHOOK_SECRET", "live-secret");
	stubLiveEnv();
	const foreign = { ...planCheckout, organization_id: "acct_someone_else" };
	const response = await handle({
		request: deliveryOf("live-secret", foreign),
	});
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({
		received: true,
		plan: false,
		reason: "unrecognised_plan_event",
	});
	expect(rpc).not.toHaveBeenCalled();
});

it("rejects a live plan event signed with the sandbox secret", async () => {
	vi.stubEnv("BACHS_LIVE_WEBHOOK_SECRET", "live-secret");
	stubLiveEnv();
	const response = await handle({
		request: deliveryOf("sandbox-secret", planCheckout),
	});
	expect(response.status).toBe(401);
	expect(rpc).not.toHaveBeenCalled();
});
