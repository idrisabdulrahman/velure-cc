import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * M2 / P1 — the delivery upgrade prompt must be honest: it names the two plans
 * that actually include delivery, with the decided monthly and annual prices,
 * and states that both periods are purchasable. It must not advertise an
 * unbuilt capability.
 */

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="https://invoicly.test/pricing">{children}</a>
	),
}));

import { DeliveryUpgradeNotice } from "./delivery-upgrade-notice";

describe("DeliveryUpgradeNotice", () => {
	const html = renderToStaticMarkup(<DeliveryUpgradeNotice />);

	it("names Starter and Pro with their monthly and annual prices", () => {
		expect(html).toContain("Starter");
		expect(html).toContain("₦6,000");
		expect(html).toContain("₦57,600");
		expect(html).toContain("Pro");
		expect(html).toContain("₦14,000");
		expect(html).toContain("₦134,400");
		expect(html).toContain("month");
		expect(html).toContain("year");
	});

	it("states that both periods are purchasable", () => {
		expect(html).toContain("monthly or annually");
		expect(html).not.toContain("no annual plan");
	});

	it("links to the purchasable tiers", () => {
		expect(html).toContain("https://invoicly.test/pricing");
		expect(html).toContain("See plans");
	});

	it("does not advertise unbuilt Pro capabilities", () => {
		const lower = html.toLowerCase();
		for (const unbuilt of ["multi-currency", "ai drafting", "crm"]) {
			expect(lower).not.toContain(unbuilt);
		}
	});
});
