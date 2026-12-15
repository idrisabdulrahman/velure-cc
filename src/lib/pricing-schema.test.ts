import { describe, expect, it } from "vitest";
import { PLAN_CATALOG } from "./entitlement";
import { buildPricingSchema, PRICING_URL } from "./pricing-schema";

/**
 * Drift guard for the `/pricing` structured data.
 *
 * The markup exists so a crawler or an AI answer engine can quote a price. A
 * price that is typed into the schema by hand would go stale the first time the
 * catalog changes, while still looking authoritative to whatever read it. These
 * assertions pin the schema to `PLAN_CATALOG`, which is the same source the
 * checkout charges from.
 */

const schema = buildPricingSchema();

describe("buildPricingSchema", () => {
	it("describes a Product with a Brand", () => {
		expect(schema["@context"]).toBe("https://schema.org");
		expect(schema["@type"]).toBe("Product");
		expect(schema.brand).toEqual({ "@type": "Brand", name: "Invoicly" });
	});

	it("emits one Offer per purchasable plan", () => {
		expect(schema.offers).toHaveLength(Object.keys(PLAN_CATALOG).length);

		for (const offer of schema.offers) {
			expect(offer["@type"]).toBe("Offer");
			expect(offer.availability).toBe("https://schema.org/InStock");
			expect(offer.url).toBe(PRICING_URL);
		}
	});

	it("takes every price from PLAN_CATALOG", () => {
		const byName = new Map(
			Object.values(PLAN_CATALOG).map((plan) => [plan.name, plan.monthly]),
		);

		for (const offer of schema.offers) {
			expect(byName.get(offer.name)).toBe(offer.price);
			expect(offer.priceCurrency).toBe("NGN");
			expect(Number.isInteger(offer.price)).toBe(true);
		}
	});

	it("survives a JSON round-trip without dropping a price", () => {
		const parsed = JSON.parse(JSON.stringify(schema)) as typeof schema;

		expect(parsed.offers).toHaveLength(schema.offers.length);
		parsed.offers.forEach((offer, index) => {
			expect(offer.price).toBe(schema.offers[index]?.price);
		});
	});

	it("claims no image it cannot serve", () => {
		// `public/` ships no social card; a dangling image URL is a broken
		// promise rather than a richer result.
		expect("image" in schema).toBe(false);
	});
});
