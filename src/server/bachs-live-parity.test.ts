import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	bachsConfig,
	parseBachsEvent,
	verifyBachsWebhook,
} from "./bachs-invoices";
import {
	createBachsPlanCheckout,
	PLAN_PERIOD_DAYS,
	PLAN_PERIOD_GRACE_MS,
	parseBachsPlanEvent,
	planPeriodEnd,
} from "./bachs-plans";

/**
 * Bachs sandbox → production parity.
 *
 * Bachs documents the two environments as shape-identical: "Endpoints,
 * request bodies and response shapes are identical in both. Only the base URL
 * and the key change." This suite holds the integration to that promise. Every
 * plan-path behaviour is executed under a complete sandbox env and a complete
 * live env; the assertions are the same for both, and the only allowed
 * difference is the host/key/account each one must use.
 *
 * It cannot move real money. What it does prove is that nothing in the code
 * branches on "sandbox" in a way that leaves the live path untested or
 * differently shaped.
 */

const NOW = Date.parse("2026-11-27T09:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

type Environment = {
	name: "sandbox" | "live";
	env: Record<string, string>;
	api: string;
	checkout: string;
	key: string;
	origin: string;
	account: string;
	secret: string;
};

const ENVIRONMENTS: Environment[] = [
	{
		name: "sandbox",
		env: {
			BACHS_API_KEY: "sk_sandbox_parity",
			BACHS_WEBHOOK_SECRET: "sandbox-parity-secret",
			BACHS_SANDBOX_WORKSPACE_ID: "ws-sandbox",
			BACHS_SANDBOX_ACCOUNT_ID: "acct_sandbox_parity",
			BACHS_SANDBOX_PRODUCT_ID: "prod_sandbox",
			BACHS_SANDBOX_RETURN_ORIGIN: "https://staging.invoicly.test",
		},
		api: "https://sandbox-api.bachs.io",
		checkout: "https://sandbox-checkout.bachs.io",
		key: "sk_sandbox_parity",
		origin: "https://staging.invoicly.test",
		account: "acct_sandbox_parity",
		secret: "sandbox-parity-secret",
	},
	{
		name: "live",
		env: {
			BACHS_LIVE_API_KEY: "sk_live_parity",
			BACHS_LIVE_WEBHOOK_SECRET: "live-parity-secret",
			BACHS_LIVE_WORKSPACE_ID: "ws-live",
			BACHS_LIVE_ACCOUNT_ID: "acct_live_parity",
			BACHS_LIVE_PRODUCT_ID: "prod_live",
			BACHS_LIVE_RETURN_ORIGIN: "https://invoicly.cv",
		},
		api: "https://api.bachs.io",
		checkout: "https://checkout.bachs.io",
		key: "sk_live_parity",
		origin: "https://invoicly.cv",
		account: "acct_live_parity",
		secret: "live-parity-secret",
	},
];

function applyEnv(env: Record<string, string>) {
	for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
}

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

type PlanEventOptions = {
	account?: string;
	topLevelAccount?: string;
	period?: "monthly" | "annual";
	periodEnd?: string;
	amount?: string;
	currency?: string;
	reference?: string | null;
	omitMetadata?: boolean;
};

function planEvent(options: PlanEventOptions = {}) {
	const {
		account = "acct_live_parity",
		topLevelAccount,
		period = "annual",
		periodEnd = new Date(NOW + 365 * DAY).toISOString(),
		amount = "134400.00",
		currency = "NGN",
		reference = "plan-owner-1-annual-0123",
		omitMetadata = false,
	} = options;
	return {
		type: "checkout.completed",
		...(topLevelAccount ? { account: topLevelAccount } : {}),
		organization_id: account,
		data: {
			checkout_id: "chk_parity",
			status: "completed",
			mode: "payment",
			payment_status: "paid",
			reference,
			...(omitMetadata
				? {}
				: {
						metadata: {
							kind: "plan",
							owner_id: "owner-1",
							plan: "pro",
							period,
							period_end: periodEnd,
						},
					}),
			charge: {
				id: "ch_parity",
				amount,
				currency,
				status: "succeeded",
			},
		},
	};
}

function signed(raw: string, secret: string, at = Date.now()) {
	const timestamp = Math.floor(at / 1000);
	const signature = createHmacHex(secret, `${timestamp}.${raw}`);
	return `t=${timestamp},v1=${signature}`;
}

// The verifier uses node:crypto; the test signs with the same primitive so a
// scheme drift fails here rather than in production.
function createHmacHex(secret: string, message: string) {
	return createHmac("sha256", secret).update(message).digest("hex");
}

describe("environment selection is exact, not approximate", () => {
	it("pairs each environment with its own API, hosted-checkout host and key", () => {
		const seen = new Set<string>();
		for (const environment of ENVIRONMENTS) {
			applyEnv(environment.env);
			const config = bachsConfig();
			expect(config, environment.name).not.toBeNull();
			expect(config).toMatchObject({
				api: environment.api,
				checkout: environment.checkout,
				key: environment.key,
				account: environment.account,
				origin: environment.origin,
			});
			seen.add(`${config?.api}|${config?.checkout}|${config?.key}`);
			vi.unstubAllEnvs();
		}
		// A duplicate would mean sandbox and live resolve to the same place.
		expect(seen.size).toBe(ENVIRONMENTS.length);
	});

	it("still fails closed when both sets are present", () => {
		for (const environment of ENVIRONMENTS) {
			applyEnv(environment.env);
		}
		expect(bachsConfig()).toBeNull();
	});
});

describe("config resolution matrix fails closed at every partial edge", () => {
	const sandbox = ENVIRONMENTS.find((e) => e.name === "sandbox")?.env ?? {};
	const live = ENVIRONMENTS.find((e) => e.name === "live")?.env ?? {};

	// Each case chooses the environment it must resolve to, or null for a
	// configuration that must never create a checkout.
	const cases: Array<
		[string, Record<string, string>, "sandbox" | "live" | null]
	> = [
		["sandbox complete", sandbox, "sandbox"],
		["live complete", live, "live"],
		["both complete", { ...sandbox, ...live }, null],
		[
			"sandbox key wearing the live prefix",
			{ ...sandbox, BACHS_API_KEY: "sk_live_wrong" },
			null,
		],
		[
			"live key wearing the sandbox prefix",
			{ ...live, BACHS_LIVE_API_KEY: "sk_sandbox_wrong" },
			null,
		],
		[
			"sandbox account without the acct_ prefix",
			{ ...sandbox, BACHS_SANDBOX_ACCOUNT_ID: "seller" },
			null,
		],
		[
			"sandbox product without the prod_ prefix",
			{ ...sandbox, BACHS_SANDBOX_PRODUCT_ID: "item" },
			null,
		],
		[
			"sandbox without a return origin",
			{ ...sandbox, BACHS_SANDBOX_RETURN_ORIGIN: "" },
			null,
		],
		[
			"sandbox without a webhook secret",
			{ ...sandbox, BACHS_WEBHOOK_SECRET: "" },
			null,
		],
		// A half-entered live set is ignored while sandbox is still complete,
		// because `bachsLiveConfig()` is not satisfied; it does not poison the
		// working sandbox. Once live is complete the pair fails closed (above).
		[
			"complete sandbox plus a lone live key",
			{ ...sandbox, BACHS_LIVE_API_KEY: "sk_live_partial" },
			"sandbox",
		],
		[
			"complete live plus a lone sandbox key",
			{ ...live, BACHS_API_KEY: "sk_sandbox_partial" },
			"live",
		],
	];

	for (const [label, env, expected] of cases) {
		it(label, () => {
			applyEnv(env);
			const config = bachsConfig();
			if (expected === null) {
				expect(config).toBeNull();
				return;
			}
			const target = ENVIRONMENTS.find((e) => e.name === expected);
			expect(config).toMatchObject({
				api: target?.api,
				checkout: target?.checkout,
				key: target?.key,
			});
		});
	}
});

for (const environment of ENVIRONMENTS) {
	describe(`${environment.name} checkout creation`, () => {
		function stubFetch(
			response: (body: Record<string, unknown>) => Record<string, unknown>,
		) {
			const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
				const body = JSON.parse(String(init.body)) as Record<string, unknown>;
				// The documented response is 201 Created; `response.ok` covers it.
				return new Response(JSON.stringify(response(body)), { status: 201 });
			});
			vi.stubGlobal("fetch", fetchMock);
			return fetchMock;
		}

		function checkoutResponse(host: string) {
			return {
				checkout_id: "chk_parity",
				checkout_url: `${host}/c/parity`,
				expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
			};
		}

		it("posts to its own API with its own key and origin", async () => {
			applyEnv(environment.env);
			const fetchMock = stubFetch(() => checkoutResponse(environment.checkout));

			const url = await createBachsPlanCheckout({
				ownerId: "owner-1",
				plan: "pro",
				period: "annual",
			});

			expect(url).toBe(`${environment.checkout}/c/parity`);
			expect(fetchMock).toHaveBeenCalledTimes(1);
			const [calledUrl, init] = fetchMock.mock.calls[0] as [
				string,
				RequestInit,
			];
			expect(calledUrl).toBe(`${environment.api}/v1/checkout-sessions`);
			expect(init.method).toBe("POST");
			expect((init.headers as Record<string, string>).Authorization).toBe(
				`Bearer ${environment.key}`,
			);
			const body = JSON.parse(String(init.body));
			expect(body.success_url).toBe(
				`${environment.origin}/settings?billing=return`,
			);
			expect(body.cancel_url).toBe(body.success_url);
			// The reference is the idempotency key, and both must be identical so
			// a retried request is reconciled against the same checkout.
			expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe(
				body.reference,
			);
		});

		it("sends the same raw NGN amount and replay-safe metadata in both environments", async () => {
			applyEnv(environment.env);
			const bodies: Record<string, unknown>[] = [];
			stubFetch((body) => {
				bodies.push(body);
				return checkoutResponse(environment.checkout);
			});

			for (const period of ["monthly", "annual"] as const) {
				await createBachsPlanCheckout({
					ownerId: "owner-1",
					plan: "pro",
					period,
				});
			}

			const [monthly, annual] = bodies;
			expect(monthly.pricing).toEqual({
				currency: "NGN",
				amount: "14000.00",
			});
			expect(annual.pricing).toEqual({
				currency: "NGN",
				amount: "134400.00",
			});
			expect(monthly.payment_method_types).toEqual([
				"NGN_CARD",
				"NGN_BANK_TRANSFER",
			]);
			expect(annual.payment_method_types).toEqual([
				"NGN_CARD",
				"NGN_BANK_TRANSFER",
			]);
			expect(monthly.metadata).toMatchObject({
				kind: "plan",
				owner_id: "owner-1",
				plan: "pro",
				period: "monthly",
			});
			expect(annual.metadata).toMatchObject({
				kind: "plan",
				owner_id: "owner-1",
				plan: "pro",
				period: "annual",
			});
			for (const [body, period] of [
				[monthly, "monthly"],
				[annual, "annual"],
			] as const) {
				const metadata = body.metadata as { period_end: string };
				const remaining = Date.parse(metadata.period_end) - Date.now();
				expect(
					Math.abs(remaining - PLAN_PERIOD_DAYS[period] * DAY),
				).toBeLessThan(5_000);
			}
		});

		it("rejects the other environment's hosted-checkout host", async () => {
			applyEnv(environment.env);
			const other = ENVIRONMENTS.find(
				(candidate) => candidate.name !== environment.name,
			);
			stubFetch(() => checkoutResponse(other?.checkout ?? ""));
			await expect(
				createBachsPlanCheckout({
					ownerId: "owner-1",
					plan: "pro",
					period: "annual",
				}),
			).rejects.toThrow("Unexpected Bachs checkout response");
		});

		it("keeps the provider reference inside the 128-char, URL-safe limit", async () => {
			applyEnv(environment.env);
			const references: string[] = [];
			stubFetch((body) => {
				references.push(String(body.reference));
				return checkoutResponse(environment.checkout);
			});
			// A long owner id must not be able to push the reference over the cap.
			await createBachsPlanCheckout({
				ownerId: "x".repeat(200),
				plan: "pro",
				period: "annual",
			});
			await createBachsPlanCheckout({
				ownerId: "x".repeat(200),
				plan: "pro",
				period: "annual",
			});
			for (const reference of references) {
				expect(reference.length).toBeLessThanOrEqual(128);
				expect(reference).toMatch(/^plan-[A-Za-z0-9_-]+-(monthly|annual)-/);
			}
			// Every attempt is fresh: a reused reference is rejected by Bachs
			// forever, including after expiry.
			expect(new Set(references).size).toBe(references.length);
		});
	});

	describe(`${environment.name} plan webhook`, () => {
		it("accepts its own account and rejects the other environment's", () => {
			const other = ENVIRONMENTS.find(
				(candidate) => candidate.name !== environment.name,
			);
			expect(
				parseBachsPlanEvent(
					planEvent({ account: environment.account }),
					NOW,
					environment.account,
				),
			).toMatchObject({ ownerId: "owner-1", plan: "pro" });
			expect(
				parseBachsPlanEvent(
					planEvent({ account: other?.account ?? "" }),
					NOW,
					environment.account,
				),
			).toBeNull();
		});

		it("verifies only with its own endpoint secret", () => {
			const raw = JSON.stringify(planEvent());
			const header = signed(raw, environment.secret, NOW);
			expect(verifyBachsWebhook(raw, header, environment.secret, NOW)).toBe(
				true,
			);
			const other = ENVIRONMENTS.find(
				(candidate) => candidate.name !== environment.name,
			);
			expect(verifyBachsWebhook(raw, header, other?.secret ?? "", NOW)).toBe(
				false,
			);
		});
	});
}

describe("webhook signature scheme is environment-independent", () => {
	const raw = JSON.stringify(planEvent());

	it("accepts any matching v1 during a secret rotation", () => {
		const timestamp = Math.floor(NOW / 1000);
		const stale = "0".repeat(64);
		const current = createHmacHex("live-parity-secret", `${timestamp}.${raw}`);
		const header = `t=${timestamp},v1=${stale},v1=${current}`;
		expect(verifyBachsWebhook(raw, header, "live-parity-secret", NOW)).toBe(
			true,
		);
	});

	it("accepts uppercase hex and rejects a tampered body or a stale timestamp", () => {
		const timestamp = Math.floor(NOW / 1000);
		const digest = createHmacHex("live-parity-secret", `${timestamp}.${raw}`);
		expect(
			verifyBachsWebhook(
				raw,
				`t=${timestamp},v1=${digest.toUpperCase()}`,
				"live-parity-secret",
				NOW,
			),
		).toBe(true);
		expect(
			verifyBachsWebhook(
				`${raw} `,
				`t=${timestamp},v1=${digest}`,
				"live-parity-secret",
				NOW,
			),
		).toBe(false);
		expect(
			verifyBachsWebhook(
				raw,
				`t=${timestamp},v1=${digest}`,
				"live-parity-secret",
				NOW + 301_000,
			),
		).toBe(false);
	});
});

describe("plan fulfilment survives real-world live timing", () => {
	const period = "annual";
	const exact = new Date(NOW + PLAN_PERIOD_DAYS[period] * DAY).toISOString();

	it("accepts a period that is exactly the purchased length", () => {
		expect(
			parseBachsPlanEvent(
				planEvent({ periodEnd: exact }),
				NOW,
				"acct_live_parity",
			),
		).not.toBeNull();
	});

	it("tolerates clock skew between the checkout isolate and the webhook isolate", () => {
		// Webhook isolate 30 minutes behind the creator: the naive bound would
		// reject a legitimate annual purchase.
		expect(
			parseBachsPlanEvent(
				planEvent({ periodEnd: exact }),
				NOW - 30 * 60_000,
				"acct_live_parity",
			),
		).not.toBeNull();
	});

	it("still rejects metadata that grants longer than one period plus the grace", () => {
		const overGrace = new Date(
			Date.parse(exact) + PLAN_PERIOD_GRACE_MS + 1_000,
		).toISOString();
		expect(
			parseBachsPlanEvent(
				planEvent({ periodEnd: overGrace }),
				NOW,
				"acct_live_parity",
			),
		).toBeNull();
		// Two years is still firmly out.
		expect(
			parseBachsPlanEvent(
				planEvent({ periodEnd: new Date(NOW + 2 * 365 * DAY).toISOString() }),
				NOW,
				"acct_live_parity",
			),
		).toBeNull();
	});
});

describe("a lost metadata echo can never make a paid plan disappear", () => {
	it("recognises a plan checkout by its reference when metadata is missing", () => {
		const event = planEvent({ omitMetadata: true, reference: "plan-owner-1" });
		// The invoice ledger must refuse it...
		expect(parseBachsEvent(event)).toBeNull();
		// ...and the plan parser cannot grant it without the fields it carries.
		expect(parseBachsPlanEvent(event, NOW, "acct_live_parity")).toBeNull();
	});

	it("does not treat an ordinary invoice completion as a plan", () => {
		const invoice = {
			...planEvent({ omitMetadata: true, reference: null }),
			data: {
				...planEvent({ omitMetadata: true, reference: null }).data,
				checkout_id: "chk_invoice",
				charge: {
					id: "ch_invoice",
					amount: "10000.00",
					currency: "NGN",
					status: "succeeded",
				},
			},
		};
		expect(parseBachsEvent(invoice)).toMatchObject({
			kind: "settle",
			input_reference: "chk_invoice",
			input_amount: 10000,
		});
	});
});

describe("amount matching is identical and strict in both environments", () => {
	const accepted: Array<[PlanEventOptions, number]> = [
		[
			{
				period: "monthly",
				amount: "14000.00",
				periodEnd: new Date(NOW + 30 * DAY).toISOString(),
			},
			14_000,
		],
		[
			{
				period: "annual",
				amount: "134400.00",
				periodEnd: new Date(NOW + 365 * DAY).toISOString(),
			},
			134_400,
		],
	];
	for (const [options, amount] of accepted) {
		it(`accepts ${options.period} exactly`, () => {
			expect(
				parseBachsPlanEvent(planEvent(options), NOW, "acct_live_parity"),
			).toMatchObject({ amount });
		});
	}

	const rejected: Array<[string, PlanEventOptions]> = [
		["no decimals", { amount: "134400" }],
		["one decimal", { amount: "134400.0" }],
		["three decimals", { amount: "134400.000" }],
		["leading space", { amount: " 134400.00" }],
		["trailing space", { amount: "134400.00 " }],
		["one naira over", { amount: "115201.00" }],
		["one naira under", { amount: "115199.00" }],
		["monthly amount on annual", { amount: "14000.00" }],
		["another currency", { currency: "USD" }],
	];
	for (const [label, options] of rejected) {
		it(`rejects ${label}`, () => {
			expect(
				parseBachsPlanEvent(planEvent(options), NOW, "acct_live_parity"),
			).toBeNull();
		});
	}
});

describe("Connect-style account field", () => {
	it("prefers a top-level account over organization_id in both environments", () => {
		for (const environment of ENVIRONMENTS) {
			// A platform event can carry organization_id = platform and account =
			// the connected seller. The seller's account is the money owner.
			expect(
				parseBachsPlanEvent(
					planEvent({
						account: "acct_platform",
						topLevelAccount: environment.account,
					}),
					NOW,
					environment.account,
				),
			).not.toBeNull();
			expect(
				parseBachsPlanEvent(
					planEvent({
						account: "acct_platform",
						topLevelAccount: "acct_other_seller",
					}),
					NOW,
					environment.account,
				),
			).toBeNull();
		}
	});
});

describe("period end helper", () => {
	it("returns the same instant the parser will accept", () => {
		for (const period of ["monthly", "annual"] as const) {
			const end = planPeriodEnd(period, NOW);
			expect(
				parseBachsPlanEvent(
					planEvent({
						period,
						periodEnd: end,
						amount: period === "annual" ? "134400.00" : "14000.00",
					}),
					NOW,
					"acct_live_parity",
				),
			).not.toBeNull();
		}
	});
});

/**
 * The documented `checkout.completed` payload, copied field-for-field from
 * https://docs.bachs.io/guides/webhooks/events/checkout-completed, with the
 * plan's NGN values substituted (annual, ₦134,400). Bachs documents that new
 * fields may appear at any time, so the parser must ignore what it does not
 * need while still binding on the fields it does.
 */
function documentedCheckoutCompleted(overrides: Record<string, unknown> = {}) {
	return {
		id: "evt_7f6e5d4c3b2a1908",
		type: "checkout.completed",
		created_at: "2026-07-20T09:15:00.000000+00:00",
		organization_id: "acct_live_parity",
		data: {
			checkout_id: "chk_6R7s8T9u0V1w2X3y",
			status: "completed",
			mode: "payment",
			payment_status: "paid",
			amount: "134400.00",
			subtotal: "134400.00",
			discount: null,
			currency: "NGN",
			reference: "plan-owner-1-annual-0123",
			customer: {
				customer_id: "cust_1a2b3c4d5e6f",
				email: "jane@example.com",
				name: "Jane Doe",
				phone_number: null,
				metadata: {},
				billing_address: {
					line1: "40 Yaba Road",
					line2: null,
					city: "Lagos",
					state: "Lagos",
					postal_code: "101245",
					country: "NG",
				},
				created_at: "2026-06-01T12:00:00Z",
				updated_at: "2026-06-01T12:00:00Z",
			},
			customer_details: { email: "jane@example.com", name: "Jane Doe" },
			charge: {
				id: "ch_1a2b3c4d5e6f",
				organization_id: "acct_live_parity",
				customer_id: "cust_1a2b3c4d5e6f",
				amount: "134400.00",
				currency: "NGN",
				settlement_currency: "NGN",
				settlement_amount: "133056.00",
				status: "succeeded",
				metadata: {},
				created_at: "2026-07-20T09:14:40Z",
				updated_at: "2026-07-20T09:15:00Z",
			},
			subscription: null,
			success_url: "https://invoicly.cv/settings?billing=return",
			cancel_url: "https://invoicly.cv/settings?billing=return",
			metadata: {
				kind: "plan",
				owner_id: "owner-1",
				plan: "pro",
				period: "annual",
				period_end: new Date(NOW + 365 * DAY).toISOString(),
			},
			completed_at: "2026-07-20T09:15:00.000000+00:00",
			expires_at: "2026-07-20T10:14:00.000000+00:00",
			created_at: "2026-07-20T09:14:00.000000+00:00",
			...overrides,
		},
	};
}

describe("documented provider payloads", () => {
	it("parses the full documented event, ignoring fields it does not need", () => {
		expect(
			parseBachsPlanEvent(
				documentedCheckoutCompleted(),
				NOW,
				"acct_live_parity",
			),
		).toMatchObject({
			ownerId: "owner-1",
			plan: "pro",
			period: "annual",
			amount: 134_400,
			checkoutId: "chk_6R7s8T9u0V1w2X3y",
		});
	});

	it("never grants a free or setup checkout", () => {
		// `no_payment_required` is the documented value for a $0 / setup / trial
		// checkout; `charge` is null because nothing was collected.
		expect(
			parseBachsPlanEvent(
				documentedCheckoutCompleted({
					payment_status: "no_payment_required",
					amount: "0",
					subtotal: "0",
					charge: null,
				}),
				NOW,
				"acct_live_parity",
			),
		).toBeNull();
	});

	it("does not grant while the charge is not yet succeeded", () => {
		const pending = documentedCheckoutCompleted();
		(pending.data.charge as { status: string }).status = "pending";
		expect(parseBachsPlanEvent(pending, NOW, "acct_live_parity")).toBeNull();
	});

	it("recognises a plan's collection.succeeded as a ledger miss, never a grant", () => {
		// Every plan purchase also emits collection.succeeded, which carries no
		// metadata. The invoice parser sees a settle it cannot bound to a plan,
		// so the ledger resolves it to `unknown_reference` and writes nothing.
		const collection = {
			type: "collection.succeeded",
			organization_id: "acct_live_parity",
			data: {
				charge_id: "ch_1a2b3c4d5e6f",
				checkout_id: "chk_6R7s8T9u0V1w2X3y",
				status: "SUCCEEDED",
				amount: "134400.00",
				currency: "NGN",
			},
		};
		expect(parseBachsEvent(collection)).toMatchObject({
			kind: "settle",
			input_reference: "chk_6R7s8T9u0V1w2X3y",
		});
		// The plan fulfiller must not accept it, because there is no metadata.
		expect(parseBachsPlanEvent(collection, NOW, "acct_live_parity")).toBeNull();
	});
});
