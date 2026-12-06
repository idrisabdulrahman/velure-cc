import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * H-4 pricing accessibility: the monthly/annual toggle must be a real 44px
 * touch target, the amount must announce its change, and the tier names must be
 * `h2` when the cards sit under the `/pricing` page `h1`.
 */

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
	}: {
		children: React.ReactNode;
		[key: string]: unknown;
	}) => <a href="/auth">{children}</a>,
}));

import { PricingCards } from "./PricingSection";

const html = renderToStaticMarkup(<PricingCards />);

describe("PricingCards accessibility", () => {
	it("sizes the period toggle as a 44px touch target", () => {
		expect(html).toContain('aria-pressed="true"');
		expect(html).toContain("min-h-11");
		expect(html).toContain("inline-flex");
	});

	it("announces the amount when the period changes", () => {
		const live = html.match(/<p[^>]*aria-live="polite"[^>]*>/g) ?? [];
		// One live region per tier card (Starter and Pro).
		expect(live.length).toBe(2);
	});

	it("defaults the tier names to h3 for a section context", () => {
		expect(html).toContain("<h3");
		expect(html).toContain("Starter");
		expect(html).toContain("Pro");
	});

	it("renders the tier names as h2 on the /pricing page", () => {
		const page = renderToStaticMarkup(<PricingCards headingLevel="h2" />);
		expect(page).toContain("<h2");
		expect(page).not.toContain("<h3");
	});
});
