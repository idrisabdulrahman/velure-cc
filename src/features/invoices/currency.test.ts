import { describe, expect, it } from "vitest";
import {
	deriveNgnMinor,
	isInvoiceCurrency,
	microToRate,
	NGN_RATE_MICRO_SCALE,
	normalizeInvoiceCurrency,
	rateToMicro,
	SUPPORTED_INVOICE_CURRENCIES,
} from "./currency";

/**
 * M4 — the pure NGN derivation. Every amount is an integer minor unit and the
 * rate is an exact integer in micro-NGN per one major unit, so no assertion
 * here can be satisfied by binary floating point.
 */
describe("invoice currency authority", () => {
	it("supports exactly NGN, USD and GBP", () => {
		expect(SUPPORTED_INVOICE_CURRENCIES).toEqual(["NGN", "USD", "GBP"]);
		expect(isInvoiceCurrency("usd")).toBe(true);
		expect(isInvoiceCurrency("eur")).toBe(false);
		expect(isInvoiceCurrency(undefined)).toBe(false);
	});

	it("normalizes an unknown currency to NGN, never guessing", () => {
		expect(normalizeInvoiceCurrency(" gbp ")).toBe("GBP");
		expect(normalizeInvoiceCurrency("EUR")).toBe("NGN");
		expect(normalizeInvoiceCurrency(null)).toBe("NGN");
	});

	it("captures a rate as an exact micro-integer, rejecting non-positive values", () => {
		expect(rateToMicro(1358.42625564)).toBe(1_358_426_256);
		expect(rateToMicro(1500)).toBe(1_500_000_000);
		expect(microToRate(1_500_000_000)).toBe(1500);
		expect(() => rateToMicro(0)).toThrow(RangeError);
		expect(() => rateToMicro(-1)).toThrow(RangeError);
		expect(() => rateToMicro(Number.NaN)).toThrow(RangeError);
		expect(() => rateToMicro(Number.POSITIVE_INFINITY)).toThrow(RangeError);
	});

	it("derives NGN minor units with half-away-from-zero rounding, once", () => {
		// $100.00 (10000 cents) at ₦1500/USD = ₦150,000.00 = 15,000,000 kobo.
		expect(deriveNgnMinor(10_000, 1_500_000_000)).toBe(15_000_000);
		// 1 kobo at a rate that lands exactly on a half rounds away from zero.
		expect(deriveNgnMinor(1, 1_500_500_000)).toBe(1501);
		expect(deriveNgnMinor(1, 1_500_400_000)).toBe(1500);
		expect(deriveNgnMinor(3, 500_000)).toBe(2);
		// Signed so a credit-note figure reconciles symmetrically.
		expect(deriveNgnMinor(-3, 500_000)).toBe(-2);
		// NGN to NGN is the identity at scale 1.
		expect(deriveNgnMinor(12_345, NGN_RATE_MICRO_SCALE)).toBe(12_345);
		expect(deriveNgnMinor(0, 1_500_000_000)).toBe(0);
	});

	it("refuses amounts or rates that are not exact integers", () => {
		expect(() => deriveNgnMinor(1.5, 1_500_000_000)).toThrow(RangeError);
		expect(() => deriveNgnMinor(100, 1500.5)).toThrow(RangeError);
		expect(() => deriveNgnMinor(100, -1)).toThrow(RangeError);
	});
});
