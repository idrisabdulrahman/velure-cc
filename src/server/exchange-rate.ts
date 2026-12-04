/**
 * M4 — the ONE server-side exchange-rate provider.
 *
 * Every foreign-currency invoice captures a live NGN-per-unit rate at issue
 * from this module. The provider is `fawazahmed0/currency-api`, published as a
 * static JSON CDN (jsDelivr, with the project's Cloudflare Pages host as its
 * documented fallback). It is free, needs no API key, has no rate limits, and
 * the data is dedicated to the public domain (CC0 1.0). Nothing here requires
 * billing (AGENTS.md §10, §13.5).
 *
 * Contract:
 *  - The response is validated before use; a missing/`0`/`NaN`/negative rate is
 *    refused rather than silently accepted.
 *  - Any failure raises `ExchangeRateUnavailableError` (stable code
 *    `EXCHANGE_RATE_UNAVAILABLE`). The caller must refuse the issuance; there is
 *    no stale or static fallback.
 *  - Caching is **per request only**: the caller passes its own `cache` map. A
 *    module-level cache is forbidden on Workers (AGENTS.md §10) and would leak a
 *    stale rate across requests.
 *  - No secret and no key: the endpoint is public.
 */

import {
	type InvoiceCurrency,
	normalizeInvoiceCurrency,
	rateToMicro,
} from "#/features/invoices/currency";

export const EXCHANGE_RATE_SOURCE = "fawazahmed0/currency-api";
export const EXCHANGE_RATE_UNAVAILABLE = "EXCHANGE_RATE_UNAVAILABLE";
export const EXCHANGE_RATE_BASE_URL =
	"https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1";

export type CapturedExchangeRate = {
	/** The invoice's own currency. */
	base: InvoiceCurrency;
	quote: "NGN";
	/** NGN per one major unit of `base`, as the provider returned it. */
	ngnPerUnit: number;
	/** Exact integer authority for the derivation (`rateToMicro(rate)`). */
	ngnPerUnitMicro: number;
	source: string;
	/** Epoch-ms the rate was captured. */
	capturedAt: number;
};

/** A refusal that must block issuance; the code is stable for surfaces. */
export class ExchangeRateUnavailableError extends Error {
	readonly code = EXCHANGE_RATE_UNAVAILABLE;
	constructor(
		message = "A live NGN exchange rate could not be captured, so the invoice was not issued.",
	) {
		super(message);
		this.name = "ExchangeRateUnavailableError";
	}
}

export type ExchangeRateDeps = {
	fetchImpl?: typeof fetch;
	now?: () => number;
	baseUrl?: string;
	/**
	 * A per-request memo keyed by currency. Never module-level: a Worker isolate
	 * serves many requests and a stored rate would leak across them.
	 */
	cache?: Map<string, Promise<CapturedExchangeRate>>;
};

/** Allocate a per-request cache. Call once per server request. */
export function createExchangeRateCache(): Map<
	string,
	Promise<CapturedExchangeRate>
> {
	return new Map();
}

/**
 * Validate the provider payload and return the NGN-per-unit rate for `base`.
 * Throws `ExchangeRateUnavailableError` on any malformed or implausible value.
 */
export function parseExchangeRatePayload(
	base: InvoiceCurrency,
	payload: unknown,
): number {
	if (!payload || typeof payload !== "object") {
		throw new ExchangeRateUnavailableError(
			"The exchange-rate response was not an object.",
		);
	}
	const record = payload as Record<string, unknown>;
	const table = record[base.toLowerCase()];
	if (!table || typeof table !== "object") {
		throw new ExchangeRateUnavailableError(
			`The exchange-rate response has no table for ${base}.`,
		);
	}
	const ngn = (table as Record<string, unknown>).ngn;
	if (typeof ngn !== "number" || !Number.isFinite(ngn) || ngn <= 0) {
		throw new ExchangeRateUnavailableError(
			`The exchange-rate response has no usable NGN rate for ${base}.`,
		);
	}
	// Validate the range once here so downstream integer math is safe.
	rateToMicro(ngn);
	return ngn;
}

/**
 * Fetch and validate the live NGN-per-unit rate for a foreign currency.
 * Throws `ExchangeRateUnavailableError` on any failure.
 */
export async function fetchNgnRate(
	base: string | InvoiceCurrency,
	deps: ExchangeRateDeps = {},
): Promise<CapturedExchangeRate> {
	const normalized = normalizeInvoiceCurrency(base);
	if (normalized === "NGN") {
		throw new ExchangeRateUnavailableError(
			"NGN has no exchange rate to capture.",
		);
	}

	const cache = deps.cache;
	const cached = cache?.get(normalized);
	if (cached) return cached;

	const pending = (async (): Promise<CapturedExchangeRate> => {
		const fetchImpl = deps.fetchImpl ?? fetch;
		const url = `${deps.baseUrl ?? EXCHANGE_RATE_BASE_URL}/currencies/${normalized.toLowerCase()}.json`;
		let response: Response;
		try {
			response = await fetchImpl(url, {
				headers: { accept: "application/json" },
			});
		} catch {
			throw new ExchangeRateUnavailableError(
				`The exchange-rate provider could not be reached for ${normalized}.`,
			);
		}
		if (!response.ok) {
			throw new ExchangeRateUnavailableError(
				`The exchange-rate provider returned HTTP ${response.status} for ${normalized}.`,
			);
		}
		let payload: unknown;
		try {
			payload = await response.json();
		} catch {
			throw new ExchangeRateUnavailableError(
				`The exchange-rate provider returned invalid JSON for ${normalized}.`,
			);
		}
		const ngnPerUnit = parseExchangeRatePayload(normalized, payload);
		return {
			base: normalized,
			quote: "NGN",
			ngnPerUnit,
			ngnPerUnitMicro: rateToMicro(ngnPerUnit),
			source: EXCHANGE_RATE_SOURCE,
			capturedAt: (deps.now ?? Date.now)(),
		};
	})();

	cache?.set(normalized, pending);
	// A failed lookup must not be memoised: a retry within the same request is
	// allowed to try again after a transient provider error.
	pending.catch(() => cache?.delete(normalized));
	return pending;
}

/**
 * The issue-time capture. NGN returns `null` (no rate is needed); a foreign
 * currency returns the captured rate or throws, which blocks issuance.
 */
export async function captureIssueRate(
	currency: string,
	deps: ExchangeRateDeps = {},
): Promise<CapturedExchangeRate | null> {
	const normalized = normalizeInvoiceCurrency(currency);
	if (normalized === "NGN") return null;
	return fetchNgnRate(normalized, deps);
}

/** The stored rate, in the invoice's own currency, to write into the columns. */
export function toCapturedInvoiceRateColumns(
	rate: CapturedExchangeRate | null,
): {
	exchangeRate: number | null;
	exchangeRateSource: string | null;
	exchangeRateCapturedAt: number | null;
} {
	if (!rate) {
		return {
			exchangeRate: null,
			exchangeRateSource: null,
			exchangeRateCapturedAt: null,
		};
	}
	return {
		exchangeRate: rate.ngnPerUnit,
		exchangeRateSource: rate.source,
		exchangeRateCapturedAt: rate.capturedAt,
	};
}
