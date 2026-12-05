import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * G2 — the pipeline upgrade prompt must be honest: it names the one plan that
 * includes the pipeline with the decided monthly and annual prices, states both
 * periods are purchasable, and makes no claim about an unenforced capability.
 */

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children: React.ReactNode }) => (
		<a href="https://invoicly.test/pricing">{children}</a>
	),
}));

import { PipelineUpgradeNotice } from "./pipeline-upgrade-notice";

describe("PipelineUpgradeNotice", () => {
	const html = renderToStaticMarkup(<PipelineUpgradeNotice />);

	it("names Pro with its monthly and annual prices", () => {
		expect(html).toContain("Pro");
		expect(html).toContain("₦14,000");
		expect(html).toContain("₦134,400");
		expect(html).toContain("month");
		expect(html).toContain("year");
	});

	it("states that both periods are purchasable", () => {
		expect(html).toContain("monthly or annually");
	});

	it("links to the purchasable tiers", () => {
		expect(html).toContain("https://invoicly.test/pricing");
		expect(html).toContain("See plans");
	});

	it("does not advertise unbuilt Pro capabilities", () => {
		const lower = html.toLowerCase();
		for (const unbuilt of ["multi-currency", "ai drafting"]) {
			expect(lower).not.toContain(unbuilt);
		}
	});
});
