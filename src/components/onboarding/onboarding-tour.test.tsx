import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TOUR_ANCHORS } from "#/lib/onboarding/tour-content";

const read = (path: string) =>
	readFileSync(new URL(path, import.meta.url), "utf8");

const dashboard = read("../dashboard/DashboardLayout.tsx");
const profile = read("../dashboard/profile-dropdown.tsx");
const invoices = read("../../routes/invoices.index.lazy.tsx");
const component = read("./onboarding-tour.tsx");
const bus = read("../../lib/onboarding/tour-bus.ts");
const css = read("./onboarding-tour.css");

describe("onboarding tour wiring", () => {
	it("renders the onboarding surfaces from the authenticated shell", () => {
		expect(dashboard).toContain("<OnboardingTour");
		expect(dashboard).toMatch(/<OnboardingTour\s+userId=\{session\.user\.id\}/);
	});

	it("exposes a data-tour anchor for every selector the tour targets", () => {
		// The shell owns every anchor except the invoices-page CTA.
		const shellAnchors = [
			TOUR_ANCHORS.workspaceSwitcher,
			TOUR_ANCHORS.nav,
			TOUR_ANCHORS.navToggle,
			TOUR_ANCHORS.search,
			TOUR_ANCHORS.account,
		];
		for (const selector of shellAnchors) {
			const value = selector.match(/\[data-tour="([^"]+)"\]/)?.[1];
			expect(value, selector).toBeTruthy();
			expect(dashboard, selector).toContain(`data-tour="${value}"`);
		}

		// Both "New invoice" affordances (empty state and toolbar) are targets.
		expect(invoices.match(/data-tour="new-invoice"/g)).toHaveLength(2);
	});

	it("replays the tour from the account menu through the event bus", () => {
		expect(profile).toContain("Take a tour");
		expect(profile).toContain("startProductTour");
		expect(bus).toContain("window.dispatchEvent");
		expect(component).toContain("START_TOUR_EVENT");
	});

	it("loads driver.js lazily so it stays out of the Worker/SSR graph", () => {
		expect(component).toMatch(/import\("driver\.js"\)/);
		expect(component).toMatch(/import\("driver\.js\/checklist"\)/);
		// No static value import of the runtime library.
		expect(component).not.toMatch(
			/^\s*import\s+\{?\s*driver\s*\}?\s+from\s+"driver\.js"/m,
		);
		// Only the CSS is a static import.
		expect(component).toContain('import "driver.js/dist/driver.css"');
		expect(component).toContain('import "driver.js/dist/checklist.css"');
	});

	it("themes both surfaces with the locked --hm-* tokens", () => {
		expect(css).toContain(".driver-popover.invoicly-tour");
		expect(css).toContain(".driver-checklist.invoicly-checklist");
		expect(css).toContain("var(--hm-accent)");
		expect(css).toContain("var(--hm-paper)");
	});
});
