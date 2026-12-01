import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TOUR_ANCHORS } from "#/lib/onboarding/tour-content";

const read = (path: string) =>
	readFileSync(new URL(path, import.meta.url), "utf8");

const dashboard = read("../dashboard/DashboardLayout.tsx");
const profile = read("../dashboard/profile-dropdown.tsx");
const invoices = read("../../routes/invoices.index.lazy.tsx");
const component = read("./onboarding-tour.tsx");
const flows = read("./guided-flows.tsx");
const quickAdd = read("../clients/quick-add-client-sheet.tsx");
const invoicePanel = read(
	"../../features/invoices/components/create-invoice-panel.tsx",
);
const settings = read("../../routes/settings.index.tsx");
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

	it("never asks a returning user to take the tour again", () => {
		// The tour auto-runs on first login, so the checklist tour item is seeded
		// from the seen flag and ticked live when the tour starts.
		expect(component).toContain("seedChecklistProgress(");
		expect(component).toContain("hasSeenTour(userId)");
		expect(component).toContain(
			"checklistUi?.complete(CHECKLIST_ITEM_IDS.tour)",
		);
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

	it("hosts the in-place guided sheets and spotlights each flow", () => {
		expect(dashboard).toContain("<GuidedFlows");
		expect(flows).toContain("OPEN_SHEET_EVENT");
		expect(flows).toContain("startFlowTour(flow)");
		expect(component).toContain("buildFlowTourSteps");
		expect(component).toContain("START_FLOW_TOUR_EVENT");
		expect(component).toContain("openOnboardingSheet");
		expect(component).toContain('startFlowTour("defaults")');
	});

	it("tags every guided-flow anchor in the surface that owns it", () => {
		const invoiceAnchors = [
			"invoice-client",
			"invoice-add-item",
			"invoice-preview",
		];
		for (const value of invoiceAnchors) {
			expect(invoicePanel, value).toContain(`data-tour="${value}"`);
		}

		const clientAnchors = ["client-name", "client-email", "client-save"];
		for (const value of clientAnchors) {
			expect(quickAdd, value).toContain(`data-tour="${value}"`);
		}

		expect(settings).toContain('data-tour="settings-business-name"');
		expect(settings).toContain('data-tour="settings-invoice-number"');
	});

	it("themes both surfaces with the locked --hm-* tokens", () => {
		expect(css).toContain(".driver-popover.invoicly-tour");
		expect(css).toContain(".driver-checklist.invoicly-checklist");
		expect(css).toContain("var(--hm-accent)");
		expect(css).toContain("var(--hm-paper)");
	});
});
