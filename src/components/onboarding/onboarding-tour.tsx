import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import "driver.js/dist/driver.css";
import "driver.js/dist/checklist.css";
import "./onboarding-tour.css";
import type { Driver } from "driver.js";
import type { Checklist } from "driver.js/checklist";
import { firstVisible } from "#/lib/onboarding/dom";
import {
	fetchOnboardingState,
	pushChecklistDismissed,
	pushTourSeen,
} from "#/lib/onboarding/server-state";
import {
	hasSeenTour,
	isChecklistDismissed,
	markChecklistDismissed,
	markTourSeen,
	readChecklistProgress,
	writeChecklistProgress,
} from "#/lib/onboarding/storage";
import {
	type FlowTour,
	openOnboardingSheet,
	START_FLOW_TOUR_EVENT,
	START_TOUR_EVENT,
	startFlowTour,
} from "#/lib/onboarding/tour-bus";
import {
	buildChecklistItems,
	buildFlowTourSteps,
	buildTourSteps,
	CHECKLIST_ITEM_IDS,
	type ChecklistTarget,
	seedChecklistProgress,
} from "#/lib/onboarding/tour-content";

/**
 * Mounts the driver.js onboarding surfaces (first-run tour + "Get started"
 * checklist) for one signed-in user. Renders nothing itself: driver.js appends
 * its own popover and widget to `<body>`.
 *
 * driver.js is imported dynamically inside the effect so it never enters the
 * Worker/SSR graph, and its CSS is code-split with this chunk rather than
 * loaded on the public marketing pages.
 *
 * `userId` is the verified session user id. It only names a local UI preference
 * (seen flag / checklist progress) and authorises nothing (AGENTS §8).
 */
export function OnboardingTour({
	userId,
}: {
	userId: string | null | undefined;
}) {
	const navigate = useNavigate();
	const navigateRef = useRef(navigate);
	navigateRef.current = navigate;

	useEffect(() => {
		if (!userId) return;
		let disposed = false;
		let teardown: (() => void) | undefined;

		void (async () => {
			const [server, { driver }, { checklist }] = await Promise.all([
				fetchOnboardingState(),
				import("driver.js"),
				import("driver.js/checklist"),
			]);
			if (disposed) return;

			// Server truth wins across devices: an account that has already seen
			// the tour or dismissed the checklist is not prompted again, even on a
			// browser whose localStorage is empty (the reported "logged into an
			// old account and it still asks" case).
			if (server?.tourSeen) markTourSeen(userId);
			if (server?.checklistDismissed) markChecklistDismissed(userId);

			const reduceMotion = window.matchMedia(
				"(prefers-reduced-motion: reduce)",
			).matches;

			// Resolved fresh each time the tour starts, so breakpoint-specific
			// anchors (mobile hamburger vs. desktop rail) are matched to whatever
			// is actually on screen.
			const resolveSteps = () =>
				buildTourSteps((selector) => firstVisible(selector));

			const tour: Driver = driver({
				animate: !reduceMotion,
				smoothScroll: !reduceMotion,
				overlayOpacity: 0.55,
				stagePadding: 6,
				stageRadius: 8,
				showProgress: true,
				progressText: "{{current}} of {{total}}",
				nextBtnText: "Next",
				prevBtnText: "Back",
				doneBtnText: "Done",
				popoverClass: "invoicly-tour",
				onDestroyed: () => markTourSeen(userId),
				steps: resolveSteps(),
			});

			const beginTour = () => {
				tour.setSteps(resolveSteps());
				// Mark immediately: "show once" must survive a mid-tour reload. The
				// checklist tour item follows the same flag, so a tour the user has
				// already been shown never nags them to take it again.
				markTourSeen(userId);
				pushTourSeen();
				checklistUi?.complete(CHECKLIST_ITEM_IDS.tour);
				tour.drive();
			};

			let autoHideTimer: number | undefined;
			let checklistUi: Checklist | null = null;
			checklistUi = checklist({
				id: "invoicly-onboarding",
				className: "invoicly-checklist",
				title: "Get started",
				description: "A few steps to your first invoice.",
				launcherText: "Get started",
				progressText: "{{done}} of {{total}} complete",
				launcherProgressText: "{{done}}/{{total}}",
				completeTitle: "You're all set",
				completeDescription: "Reopen the tour any time from your account menu.",
				completeLauncherText: "All done",
				position: "bottom-right",
				offset: { x: 20, y: 20 },
				allowManualComplete: true,
				items: buildChecklistItems({
					steps: resolveSteps(),
					openFlow: (flow) => openOnboardingSheet(flow),
					goTo: (to: ChecklistTarget) => {
						navigateRef.current({ to });
						// The settings page is where identity and invoice numbering are
						// actually editable; spotlight it once it renders.
						if (to === "/settings") startFlowTour("defaults");
					},
				}),
				completed: seedChecklistProgress(
					readChecklistProgress(userId),
					hasSeenTour(userId),
				),
				onProgress: ({ completed }) =>
					writeChecklistProgress(userId, completed),
				onComplete: () => {
					autoHideTimer = window.setTimeout(() => {
						checklistUi?.hide();
						markChecklistDismissed(userId);
						pushChecklistDismissed();
					}, 4000);
				},
			});

			// Lets the user cancel the launcher: driver.js gives the checklist no
			// per-launcher dismiss, so a small × is appended to the launcher and
			// records the dismissal locally and on the server.
			const attachChecklistDismiss = (instance: Checklist) => {
				const launcher = document.querySelector<HTMLElement>(
					".driver-checklist.invoicly-checklist .driver-checklist-launcher",
				);
				if (!launcher || launcher.querySelector(".invoicly-checklist-dismiss"))
					return;
				const close = document.createElement("span");
				close.className = "invoicly-checklist-dismiss";
				close.setAttribute("role", "button");
				close.setAttribute("tabindex", "0");
				close.setAttribute("aria-label", "Hide the Get started checklist");
				close.textContent = "\u00d7";
				const dismiss = (event: Event) => {
					event.preventDefault();
					event.stopPropagation();
					instance.hide();
					markChecklistDismissed(userId);
					pushChecklistDismissed();
				};
				close.addEventListener("click", dismiss);
				close.addEventListener("keydown", (event) => {
					if (event.key === "Enter" || event.key === " ") dismiss(event);
				});
				launcher.appendChild(close);
			};

			if (!isChecklistDismissed(userId)) {
				checklistUi.show();
				attachChecklistDismiss(checklistUi);
			}

			const onStartEvent = () => beginTour();
			window.addEventListener(START_TOUR_EVENT, onStartEvent);

			// ── Guided flow spotlights ──────────────────────────────────────
			// A checklist step opens its sheet (or navigates to Settings) and then
			// asks for a short spotlight. The surface may still be mounting, so
			// probe for its anchors for a bounded window before giving up.
			let flowDriver: Driver | null = null;
			let flowRetryTimer: number | undefined;

			const stopFlowTour = () => {
				if (flowRetryTimer) window.clearTimeout(flowRetryTimer);
				flowRetryTimer = undefined;
				flowDriver?.destroy();
				flowDriver = null;
			};

			const runFlowTour = (flow: FlowTour): boolean => {
				const steps = buildFlowTourSteps(flow, (selector) =>
					firstVisible(selector),
				);
				if (steps.length === 0) return false;
				flowDriver?.destroy();
				flowDriver = driver({
					animate: !reduceMotion,
					smoothScroll: !reduceMotion,
					overlayOpacity: 0.55,
					stagePadding: 6,
					stageRadius: 8,
					showProgress: true,
					progressText: "{{current}} of {{total}}",
					nextBtnText: "Next",
					prevBtnText: "Back",
					doneBtnText: "Got it",
					popoverClass: "invoicly-tour",
					onDestroyed: () => {
						flowDriver = null;
					},
					steps,
				});
				flowDriver.drive();
				return true;
			};

			const onFlowTourEvent = (event: Event) => {
				const flow = (event as CustomEvent<FlowTour>).detail;
				if (flow !== "invoice" && flow !== "client" && flow !== "defaults")
					return;
				stopFlowTour();
				// Never stack two overlays; a replay in progress yields to the step.
				if (tour.isActive()) tour.destroy();
				let attempts = 0;
				const attempt = () => {
					if (disposed) return;
					if (runFlowTour(flow)) return;
					if (attempts++ >= 30) return;
					flowRetryTimer = window.setTimeout(attempt, 100);
				};
				flowRetryTimer = window.setTimeout(attempt, 120);
			};
			window.addEventListener(START_FLOW_TOUR_EVENT, onFlowTourEvent);

			let autoStartTimer: number | undefined;
			if (!hasSeenTour(userId)) {
				// Let the first paint (and the invoices CTA, on the default route)
				// settle before cutting the overlay.
				autoStartTimer = window.setTimeout(() => {
					if (!disposed && !tour.isActive()) beginTour();
				}, 700);
			}

			teardown = () => {
				window.removeEventListener(START_TOUR_EVENT, onStartEvent);
				window.removeEventListener(START_FLOW_TOUR_EVENT, onFlowTourEvent);
				stopFlowTour();
				if (autoStartTimer) window.clearTimeout(autoStartTimer);
				if (autoHideTimer) window.clearTimeout(autoHideTimer);
				tour.destroy();
				checklistUi?.hide();
			};
		})();

		return () => {
			disposed = true;
			teardown?.();
		};
	}, [userId]);

	return null;
}
