/**
 * A tiny event bus so a control anywhere in the shell (the account menu) can
 * ask the tour orchestrator to start, without threading a callback through
 * every layer. The orchestrator subscribes while it is mounted.
 */

export const START_TOUR_EVENT = "invoicly:start-tour";

/** Ask the mounted tour orchestrator to (re)start the tour. No-op on the server. */
export function startProductTour(): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new Event(START_TOUR_EVENT));
}
