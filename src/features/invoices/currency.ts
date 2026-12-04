/**
 * M4 — one authority for money across currencies.
 *
 * Each invoice's own currency is the money authority for that invoice. A
 * foreign-currency invoice captures a live NGN-per-unit rate at issue; the NGN
 * equivalent is derived for reporting and tax only and is never a second
 * authority. Amounts are integer minor units (kobo / cents / pence) and the
 * rate is carried as an exact integer in **micro-NGN per one major unit**
 * (`ngnPerUnitMicro`, scale `NGN_RATE_MICRO_SCALE`); no float ever touches a
 * money amount.
 *
 * Rounding rule (the single source of truth is `deriveNgnMinor`): round half
 * away from zero, applied exactly once at the NGN boundary. This mirrors the
 * tax engine's `applyBps` rule so VAT/WHT and the NGN lens agree.
 */

export const SUPPORTED_INVOICE_CURRENCIES = ["NGN", "USD", "GBP"] as const;

export type InvoiceCurrency = (typeof SUPPORTED_INVOICE_CURRENCIES)[number];

/** NGN per one major foreign unit, scaled by this factor to an exact integer. */
export const NGN_RATE_MICRO_SCALE = 1_000_000;

export function isInvoiceCurrency(value: unknown): value is InvoiceCurrency {
	if (typeof value !== "string") return false;
	const normalized = value.trim().toUpperCase();
	return (SUPPORTED_INVOICE_CURRENCIES as readonly string[]).includes(
		normalized,
	);
}

export function normalizeInvoiceCurrency(
	value: unknown,
	fallback: InvoiceCurrency = "NGN",
): InvoiceCurrency {
	const normalized =
		typeof value === "string" ? value.trim().toUpperCase() : "";
	return (SUPPORTED_INVOICE_CURRENCIES as readonly string[]).includes(
		normalized,
	)
		? (normalized as InvoiceCurrency)
		: fallback;
}

/**
 * Convert a decimal NGN-per-unit rate into the exact integer micro-unit form
 * that is the rate authority for all NGN derivation. The rate is validated and
 * rounded half away from zero to the nearest micro-unit; this is the ONLY place
 * a rate becomes an integer.
 */
export function rateToMicro(rate: number): number {
	if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) {
		throw new RangeError("Exchange rate must be a positive finite number.");
	}
	const micro = Math.round(rate * NGN_RATE_MICRO_SCALE);
	if (!Number.isSafeInteger(micro) || micro <= 0) {
		throw new RangeError("Exchange rate is outside the supported range.");
	}
	return micro;
}

/** The inverse of `rateToMicro`, for display only. */
export function microToRate(ngnPerUnitMicro: number): number {
	if (!Number.isSafeInteger(ngnPerUnitMicro) || ngnPerUnitMicro <= 0) {
		throw new RangeError("ngnPerUnitMicro must be a positive safe integer.");
	}
	return ngnPerUnitMicro / NGN_RATE_MICRO_SCALE;
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = -MAX_SAFE;

/**
 * NGN equivalent, in NGN minor units, of an amount held in the invoice's own
 * currency.
 *
 * @param amountMinor minor units of the invoice currency (kobo / cents / pence)
 * @param ngnPerUnitMicro micro-NGN per one major unit (`rateToMicro(rate)`)
 *
 * Integer arithmetic only; rounded half away from zero exactly once. The
 * derivation is signed so a credit-note figure can be reconciled too.
 */
export function deriveNgnMinor(
	amountMinor: number,
	ngnPerUnitMicro: number,
): number {
	if (!Number.isSafeInteger(amountMinor)) {
		throw new RangeError("amountMinor must be a safe integer.");
	}
	if (!Number.isSafeInteger(ngnPerUnitMicro) || ngnPerUnitMicro < 0) {
		throw new RangeError(
			"ngnPerUnitMicro must be a non-negative safe integer.",
		);
	}
	const product = BigInt(amountMinor) * BigInt(ngnPerUnitMicro);
	const scale = BigInt(NGN_RATE_MICRO_SCALE);
	const negative = product < 0n;
	const magnitude = negative ? -product : product;
	const rounded = (magnitude * 2n + scale) / (scale * 2n);
	const signed = negative ? -rounded : rounded;
	if (signed > MAX_SAFE || signed < MIN_SAFE) {
		throw new RangeError("NGN equivalent exceeds the safe minor-unit range.");
	}
	return Number(signed);
}

/** The captured rate shape persisted on an invoice (columns `exchange_*`). */
export type CapturedInvoiceRate = {
	/** NGN per one major unit of the invoice currency. */
	ngnPerUnit: number;
	/** The provider identifier, e.g. `fawazahmed0/currency-api`. */
	source: string;
	/** Epoch-ms the rate was captured at issue. */
	capturedAt: number;
};
