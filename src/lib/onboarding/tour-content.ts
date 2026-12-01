import type { DriveStep, Popover } from "driver.js";
import type { ChecklistItem } from "driver.js/checklist";
import type { FlowTour, GuidedSheetFlow } from "./tour-bus";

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

/**
 * `data-tour` anchors for the guided first-run flows. The invoice anchors live
 * inside the composer dialog, the client anchors inside the quick-add sheet,
 * and the defaults anchors on the editable General settings page.
 */
export const GUIDED_FLOW_ANCHORS = {
	invoiceClient: '[data-tour="invoice-client"]',
	invoiceAddItem: '[data-tour="invoice-add-item"]',
	invoicePreview: '[data-tour="invoice-preview"]',
	clientName: '[data-tour="client-name"]',
	clientEmail: '[data-tour="client-email"]',
	clientSave: '[data-tour="client-save"]',
	settingsBusinessName: '[data-tour="settings-business-name"]',
	settingsInvoiceNumber: '[data-tour="settings-invoice-number"]',
} as const;

const FLOW_STEP_SPECS: Record<FlowTour, readonly StepSpec[]> = {
	invoice: [
		{
			selector: GUIDED_FLOW_ANCHORS.invoiceClient,
			popover: {
				title: "Start with the client",
				description:
					"Pick who this invoice is for. No client yet? Close this and use “Add a client” from the checklist first.",
				side: "bottom",
				align: "start",
			},
		},
		{
			selector: GUIDED_FLOW_ANCHORS.invoiceAddItem,
			popover: {
				title: "Add what you are charging for",
				description:
					"Each line takes a description, quantity and price. VAT is worked out from the line classification.",
				side: "top",
				align: "start",
			},
		},
		{
			selector: GUIDED_FLOW_ANCHORS.invoicePreview,
			popover: {
				title: "Preview, then send or share",
				description:
					"You will see the finished invoice before anything is issued. Sending and public links come after the preview.",
				side: "top",
				align: "end",
			},
		},
	],
	client: [
		{
			selector: GUIDED_FLOW_ANCHORS.clientName,
			popover: {
				title: "Start with the client's name",
				description:
					"That is the only required field. Everything else can wait until you need it.",
				side: "bottom",
				align: "start",
			},
		},
		{
			selector: GUIDED_FLOW_ANCHORS.clientEmail,
			popover: {
				title: "Add an email only if you will send invoices",
				description:
					"An email is optional. Without one you can still share the public invoice link.",
				side: "bottom",
				align: "start",
			},
		},
		{
			selector: GUIDED_FLOW_ANCHORS.clientSave,
			popover: {
				title: "Save, then bill them",
				description:
					"Saving adds the client to this workspace so they appear in the invoice you are building.",
				side: "top",
				align: "end",
			},
		},
	],
	defaults: [
		{
			selector: GUIDED_FLOW_ANCHORS.settingsBusinessName,
			popover: {
				title: "Your business identity",
				description:
					"This name, plus your TIN and address below, prints on every invoice you send.",
				side: "bottom",
				align: "start",
			},
		},
		{
			selector: GUIDED_FLOW_ANCHORS.settingsInvoiceNumber,
			popover: {
				title: "Choose how invoices are numbered",
				description:
					"Pick a prefix like INV or your business name. Numbers stay unique per workspace. Tax detail lives under Compliance.",
				side: "top",
				align: "start",
			},
		},
	],
};

/**
 * Build the spotlight steps for one guided flow, keeping only anchors that are
 * currently on screen. An empty result means the surface has not rendered yet;
 * the orchestrator retries for a short window.
 */
export function buildFlowTourSteps(
	flow: FlowTour,
	resolve: (selector: string) => Element | null,
): DriveStep[] {
	const steps: DriveStep[] = [];
	for (const spec of FLOW_STEP_SPECS[flow]) {
		if (!spec.selector) continue;
		const element = resolve(spec.selector);
		if (!element) continue;
		steps.push({ element, popover: spec.popover });
	}
	return steps;
}

/** In-app destinations the checklist items navigate to. */
export type ChecklistTarget = "/invoices/new" | "/clients/new" | "/settings";

export const CHECKLIST_ITEM_IDS = {
	tour: "take-the-tour",
	invoice: "create-invoice",
	client: "add-client",
	defaults: "business-defaults",
} as const;

/**
 * Seed the completed checklist ids with the tour item once the user has already
 * seen the tour. The tour auto-runs on first login, so without this the
 * checklist would still list "Take the product tour" as outstanding and push the
 * user to sit through it a second time.
 *
 * Pure so the seeding rule is unit-tested without storage or a DOM.
 */
export function seedChecklistProgress(
	completed: readonly string[],
	tourSeen: boolean,
): string[] {
	if (!tourSeen || completed.includes(CHECKLIST_ITEM_IDS.tour)) {
		return [...completed];
	}
	return [...completed, CHECKLIST_ITEM_IDS.tour];
}

/**
 * Build the "Get started" checklist items. The tour item launches the tour and
 * ticks once it has been seen. The invoice and client items open their in-place
 * sheets (falling back to a navigation when no flow host is mounted); the
 * defaults item navigates to the editable General settings page.
 */
export function buildChecklistItems(input: {
	steps: DriveStep[];
	goTo: (to: ChecklistTarget) => void;
	openFlow?: (flow: GuidedSheetFlow) => void;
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
			action: () =>
				input.openFlow
					? input.openFlow("invoice")
					: input.goTo("/invoices/new"),
		},
		{
			id: CHECKLIST_ITEM_IDS.client,
			title: "Add a client",
			description: "Save billing details once and reuse them.",
			action: () =>
				input.openFlow ? input.openFlow("client") : input.goTo("/clients/new"),
		},
		{
			id: CHECKLIST_ITEM_IDS.defaults,
			title: "Set your business defaults",
			description: "Company identity, invoice naming and tax.",
			action: () => input.goTo("/settings"),
		},
	];
}
