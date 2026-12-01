/**
 * A tiny event bus so a control anywhere in the shell (the account menu, the
 * "Get started" checklist) can ask the onboarding orchestrator to start the
 * product tour or open a guided first-run flow, without threading callbacks
 * through every layer. The orchestrator/flow host subscribe while mounted.
 */

export const START_TOUR_EVENT = "invoicly:start-tour";

/** Ask the mounted tour orchestrator to (re)start the tour. No-op on the server. */
export function startProductTour(): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new Event(START_TOUR_EVENT));
}

/** In-place first-run surfaces the checklist can open without navigating. */
export type GuidedSheetFlow = "invoice" | "client";

/** Guided spotlight flows: the two sheets plus the settings page. */
export type FlowTour = GuidedSheetFlow | "defaults";

export const OPEN_SHEET_EVENT = "invoicly:onboarding-open-sheet";
export const START_FLOW_TOUR_EVENT = "invoicly:onboarding-start-flow-tour";

/** Ask the flow host to open an in-place sheet. No-op on the server. */
export function openOnboardingSheet(flow: GuidedSheetFlow): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(
		new CustomEvent<GuidedSheetFlow>(OPEN_SHEET_EVENT, { detail: flow }),
	);
}

/** Ask the tour orchestrator to spotlight a guided flow. No-op on the server. */
export function startFlowTour(flow: FlowTour): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(
		new CustomEvent<FlowTour>(START_FLOW_TOUR_EVENT, { detail: flow }),
	);
}
