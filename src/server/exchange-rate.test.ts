import { describe, expect, it } from "vitest";
import {
	captureIssueRate,
	createExchangeRateCache,
	EXCHANGE_RATE_BASE_URL,
	EXCHANGE_RATE_SOURCE,
	EXCHANGE_RATE_UNAVAILABLE,
	ExchangeRateUnavailableError,
	fetchNgnRate,
	parseExchangeRatePayload,
	toCapturedInvoiceRateColumns,
} from "./exchange-rate";

/**
 * M4 — the one server-side rate provider. Every test injects `fetchImpl`; the
 * suite never touches the network (AGENTS.md §9). The provider is the free,
 * key-less fawazahmed0/currency-api published on jsDelivr.
 */

function responseWith(
	payload: unknown,
	init: { ok?: boolean; status?: number } = {},
) {
	return {
		ok: init.ok ?? true,
		status: init.status ?? 200,
		json: async () => payload,
	} as Response;
}

const usdPayload = {
	date: "2026-12-04",
	usd: { ngn: 1358.42625564, eur: 0.85 },
};
const gbpPayload = { date: "2026-12-04", gbp: { ngn: 1760.9248383 } };

describe("parseExchangeRatePayload", () => {
	it("reads the NGN rate for the invoice currency", () => {
		expect(parseExchangeRatePayload("USD", usdPayload)).toBe(1358.42625564);
		expect(parseExchangeRatePayload("GBP", gbpPayload)).toBeCloseTo(
			1760.9248383,
			6,
		);
	});

	it("refuses a payload with no usable NGN rate", () => {
		for (const bad of [
			null,
			"nope",
			{},
			{ usd: {} },
			{ usd: { ngn: 0 } },
			{ usd: { ngn: -1 } },
			{ usd: { ngn: "many" } },
			{ usd: { ngn: Number.NaN } },
		]) {
			expect(() => parseExchangeRatePayload("USD", bad)).toThrow(
				ExchangeRateUnavailableError,
			);
		}
	});
});

describe("fetchNgnRate", () => {
	it("captures the live rate from the named free provider", async () => {
		let requested = "";
		const rate = await fetchNgnRate("USD", {
			fetchImpl: (async (url: string) => {
				requested = String(url);
				return responseWith(usdPayload);
			}) as unknown as typeof fetch,
			now: () => 1_700_000_000_000,
		});

		expect(requested).toBe(`${EXCHANGE_RATE_BASE_URL}/currencies/usd.json`);
		expect(rate).toMatchObject({
			base: "USD",
			quote: "NGN",
			ngnPerUnit: 1358.42625564,
			ngnPerUnitMicro: 1_358_426_256,
			source: EXCHANGE_RATE_SOURCE,
			capturedAt: 1_700_000_000_000,
		});
	});

	it("caches within the request only, keyed by currency", async () => {
		const cache = createExchangeRateCache();
		let calls = 0;
		const fetchImpl = (async () => {
			calls += 1;
			return responseWith(usdPayload);
		}) as unknown as typeof fetch;

		const [a, b] = await Promise.all([
			fetchNgnRate("USD", { fetchImpl, cache }),
			fetchNgnRate("USD", { fetchImpl, cache }),
		]);
		expect(calls).toBe(1);
		expect(a).toEqual(b);

		await fetchNgnRate("GBP", {
			cache,
			fetchImpl: (async () => {
				calls += 1;
				return responseWith(gbpPayload);
			}) as unknown as typeof fetch,
		});
		expect(calls).toBe(2);
	});

	it("does not memoise a failure", async () => {
		const cache = createExchangeRateCache();
		let calls = 0;
		const fetchImpl = (async () => {
			calls += 1;
			if (calls === 1) throw new Error("offline");
			return responseWith(usdPayload);
		}) as unknown as typeof fetch;

		await expect(fetchNgnRate("USD", { fetchImpl, cache })).rejects.toThrow(
			ExchangeRateUnavailableError,
		);
		await expect(
			fetchNgnRate("USD", { fetchImpl, cache }),
		).resolves.toMatchObject({ base: "USD" });
		expect(calls).toBe(2);
	});

	it("refuses a network error, a non-OK status and invalid JSON", async () => {
		const cases: Array<typeof fetch> = [
			(async () => {
				throw new Error("offline");
			}) as unknown as typeof fetch,
			(async () =>
				responseWith(
					{},
					{ ok: false, status: 503 },
				)) as unknown as typeof fetch,
			(async () =>
				({
					ok: true,
					status: 200,
					json: async () => {
						throw new Error("bad json");
					},
				}) as unknown as Response) as unknown as typeof fetch,
		];
		for (const fetchImpl of cases) {
			await expect(fetchNgnRate("USD", { fetchImpl })).rejects.toMatchObject({
				code: EXCHANGE_RATE_UNAVAILABLE,
			});
		}
	});
});

describe("captureIssueRate", () => {
	it("needs no rate for NGN", async () => {
		let called = false;
		const rate = await captureIssueRate("NGN", {
			fetchImpl: (async () => {
				called = true;
				return responseWith(usdPayload);
			}) as unknown as typeof fetch,
		});
		expect(rate).toBeNull();
		expect(called).toBe(false);
	});

	it("blocks issuance when the live rate cannot be captured", async () => {
		await expect(
			captureIssueRate("GBP", {
				fetchImpl: (async () => {
					throw new Error("provider down");
				}) as unknown as typeof fetch,
			}),
		).rejects.toMatchObject({ code: EXCHANGE_RATE_UNAVAILABLE });
	});

	it("maps a captured rate to the persisted columns, and null to all-null", () => {
		expect(toCapturedInvoiceRateColumns(null)).toEqual({
			exchangeRate: null,
			exchangeRateSource: null,
			exchangeRateCapturedAt: null,
		});
		expect(
			toCapturedInvoiceRateColumns({
				base: "USD",
				quote: "NGN",
				ngnPerUnit: 1358.42625564,
				ngnPerUnitMicro: 1_358_426_256,
				source: EXCHANGE_RATE_SOURCE,
				capturedAt: 1_700_000_000_000,
			}),
		).toEqual({
			exchangeRate: 1358.42625564,
			exchangeRateSource: EXCHANGE_RATE_SOURCE,
			exchangeRateCapturedAt: 1_700_000_000_000,
		});
	});
});
