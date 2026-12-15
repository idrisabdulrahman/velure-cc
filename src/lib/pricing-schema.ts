import { PLAN_CATALOG } from "#/lib/entitlement";

/** Canonical production URL for the pricing page. */
export const PRICING_URL = "https://invoicly.cv/pricing";

/**
 * `schema.org/Product` describing the two purchasable plans, for the `/pricing`
 * route's `script:ld+json` meta entry.
 *
 * Amounts are read from `PLAN_CATALOG` rather than typed here. The whole point
 * of the markup is that a crawler or an AI answer engine can quote the price,
 * so a hand-typed number would be worse than no markup at all: it would go
 * stale silently while still looking authoritative. `pricing-schema.test.ts`
 * pins that coupling.
 *
 * `image` is intentionally absent — `public/` ships no social card, and an
 * `og:image` pointing at a file that does not exist is a broken promise, not a
 * rich result.
 */
export function buildPricingSchema() {
	return {
		"@context": "https://schema.org",
		"@type": "Product",
		name: "Invoicly",
		description:
			"Invoicing workspace for Nigerian businesses: VAT and WHT fields, public invoice links, payment reminders, and accountant-ready exports.",
		brand: { "@type": "Brand", name: "Invoicly" },
		url: PRICING_URL,
		offers: Object.values(PLAN_CATALOG).map((plan) => ({
			"@type": "Offer",
			name: plan.name,
			price: plan.monthly,
			priceCurrency: "NGN",
			url: PRICING_URL,
			availability: "https://schema.org/InStock",
		})),
	};
}
