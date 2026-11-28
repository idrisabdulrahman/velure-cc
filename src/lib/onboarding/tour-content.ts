import type { DriveStep, Popover } from "driver.js";
import type { ChecklistItem } from "driver.js/checklist";

/**
 * Pure, framework-free definitions for the onboarding surfaces. The React
 * orchestrator (`src/components/onboarding/onboarding-tour.tsx`) owns the
 * driver.js instances; everything that can be reasoned about without a DOM
 * lives here so it stays unit-testable and out of the bundle's hot path.
 */

/**
 * `data-tour` anchors added to the dashboard shell and the invoices page.
 * Kept as selectors (not ids) so several elements may share one anchor when
 * the shell renders breakpoint-specific variants.
 */
export const TOUR_ANCHORS = {
	workspaceSwitcher: '[data-tour="workspace-switcher"]',
	nav: '[data-tour="nav"]',
	navToggle: '[data-tour="nav-toggle"]',
	search: '[data-tour="search"]',
	newInvoice: '[data-tour="new-invoice"]',
	account: '[data-tour="account"]',
} as const;

type StepSpec = {
	/** Anchor selector; omitted for the centred welcome/summary steps. */
	selector?: string;
	popover: Popover;
};

const STEP_SPECS: readonly StepSpec[] = [
	{
		popover: {
			title: "Welcome to Invoicly",
			description:
				"A quick tour of where everything lives. You can leave at any point with Escape.",
		},
	},
	{
		selector: TOUR_ANCHORS.workspaceSwitcher,
		popover: {
			title: "Your workspace",
			description:
				"Invoice totals, clients and settings all belong to the active workspace shown here.",
			side: "right",
			align: "start",
		},
	},
	{
		selector: TOUR_ANCHORS.nav,
		popover: {
			title: "Everything in one rail",
			description:
				"Invoices, clients, reports and expenses are one click away. Counts update as your workspace fills up.",
			side: "right",
			align: "start",
		},
	},
	{
		selector: TOUR_ANCHORS.navToggle,
		popover: {
			title: "Open the menu",
			description:
				"On a smaller screen the rail tucks away behind this button.",
			side: "bottom",
			align: "start",
		},
	},
	{
		selector: TOUR_ANCHORS.newInvoice,
		popover: {
			title: "Create an invoice",
			description:
				"Start here: pick a client, add line items, and Invoicly shows VAT and WHT before you send.",
			side: "bottom",
			align: "end",
		},
	},
	{
		selector: TOUR_ANCHORS.search,
		popover: {
			title: "Search or jump anywhere",
			description:
				"Press ⌘K (Ctrl-K) from anywhere to find a client, an invoice or a destination.",
			side: "bottom",
			align: "end",
		},
	},
	{
		selector: TOUR_ANCHORS.account,
		popover: {
			title: "Your account",
			description:
				"Reopen this tour, switch theme, or sign out from here whenever you need it.",
			side: "bottom",
			align: "end",
		},
	},
	{
		popover: {
			title: "You're ready",
			description:
				"That's the tour. Open the Get started checklist any time to pick up where you left off.",
		},
	},
];

/**
 * Build the tour steps, keeping only those whose anchor is currently visible.
 * `resolve` returns the visible element for a selector, or null. Steps without
 * a selector (the welcome and summary screens) are always kept.
 */
export function buildTourSteps(
	resolve: (selector: string) => Element | null,
): DriveStep[] {
	const steps: DriveStep[] = [];
	for (const spec of STEP_SPECS) {
		if (!spec.selector) {
			steps.push({ popover: spec.popover });
			continue;
		}
		const element = resolve(spec.selector);
		if (!element) continue;
		steps.push({ element, popover: spec.popover });
	}
	return steps;
}

/** The number of steps the tour would show if every anchor were visible. */
export const TOUR_STEP_COUNT = STEP_SPECS.length;

/** In-app destinations the checklist items navigate to. */
export type ChecklistTarget =
	| "/invoices/new"
	| "/clients/new"
	| "/settings/compliance";

export const CHECKLIST_ITEM_IDS = {
	tour: "take-the-tour",
	invoice: "create-invoice",
	client: "add-client",
	defaults: "business-defaults",
} as const;

/**
 * Build the "Get started" checklist items. The tour item launches the tour and
 * ticks only when the tour is finished; the rest are SPA navigations that tick
 * on click.
 */
export function buildChecklistItems(input: {
	steps: DriveStep[];
	goTo: (to: ChecklistTarget) => void;
}): ChecklistItem[] {
	return [
		{
			id: CHECKLIST_ITEM_IDS.tour,
			title: "Take the product tour",
			description: "The guided walkthrough of the workspace.",
			tour: input.steps,
		},
		{
			id: CHECKLIST_ITEM_IDS.invoice,
			title: "Create your first invoice",
			description: "Add a client, line items, then share the link.",
			action: () => input.goTo("/invoices/new"),
		},
		{
			id: CHECKLIST_ITEM_IDS.client,
			title: "Add a client",
			description: "Save billing details once and reuse them.",
			action: () => input.goTo("/clients/new"),
		},
		{
			id: CHECKLIST_ITEM_IDS.defaults,
			title: "Set your business defaults",
			description: "Company identity, tax rules and invoice naming.",
			action: () => input.goTo("/settings/compliance"),
		},
	];
}
