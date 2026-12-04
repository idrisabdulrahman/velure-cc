import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * M2 — the delivery upgrade prompt must be honest: it names the two plans that
 * actually include delivery, with the decided monthly prices, and says there is
 * no annual plan. It must not advertise an unbuilt capability.
 */

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="https://invoicly.test/pricing">{children}</a>
	),
}));

import { DeliveryUpgradeNotice } from "./delivery-upgrade-notice";

describe("DeliveryUpgradeNotice", () => {
	const html = renderToStaticMarkup(<DeliveryUpgradeNotice />);

	it("names Starter and Pro with their monthly prices", () => {
		expect(html).toContain("Starter");
		expect(html).toContain("₦6,000");
		expect(html).toContain("Pro");
		expect(html).toContain("₦14,000");
		expect(html).toContain("month");
	});

	it("states that no annual plan is offered", () => {
		expect(html).toContain("no annual plan");
	});

	it("does not advertise unbuilt Pro capabilities", () => {
		const lower = html.toLowerCase();
		for (const unbuilt of ["multi-currency", "ai drafting", "crm"]) {
			expect(lower).not.toContain(unbuilt);
		}
	});
});
