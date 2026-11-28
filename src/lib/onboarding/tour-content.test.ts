import { describe, expect, it, vi } from "vitest";
import {
	buildChecklistItems,
	buildTourSteps,
	CHECKLIST_ITEM_IDS,
	type ChecklistTarget,
	TOUR_ANCHORS,
	TOUR_STEP_COUNT,
} from "./tour-content";

const element = {} as Element;

/** A resolver that reports every anchor as visible. */
const allVisible = () => element;

describe("buildTourSteps", () => {
	it("keeps every step when all anchors are visible, welcome first and summary last", () => {
		const steps = buildTourSteps(allVisible);

		expect(steps).toHaveLength(TOUR_STEP_COUNT);
		// Centred bookends carry no element.
		expect(steps[0].element).toBeUndefined();
		expect(steps[steps.length - 1].element).toBeUndefined();
		// Anchored steps resolve to the element the resolver returned.
		expect(steps[1].element).toBe(element);
		expect(
			steps.every((step) => step.popover?.title && step.popover.description),
		).toBe(true);
	});

	it("omits steps whose anchor is not on screen, keeping order", () => {
		const resolve = (selector: string) =>
			selector === TOUR_ANCHORS.newInvoice ? null : element;

		const steps = buildTourSteps(resolve);

		expect(steps).toHaveLength(TOUR_STEP_COUNT - 1);
		expect(
			steps.some((step) => step.popover?.title === "Create an invoice"),
		).toBe(false);
	});

	it("still shows the two centred bookends when nothing is anchored", () => {
		const steps = buildTourSteps(() => null);

		expect(steps).toHaveLength(2);
		expect(steps[0].element).toBeUndefined();
		expect(steps[1].element).toBeUndefined();
	});
});

describe("buildChecklistItems", () => {
	it("uses stable ids and wires the tour item to the tour steps", () => {
		const steps = buildTourSteps(allVisible);
		const items = buildChecklistItems({ steps, goTo: () => {} });

		expect(items.map((item) => item.id)).toEqual([
			CHECKLIST_ITEM_IDS.tour,
			CHECKLIST_ITEM_IDS.invoice,
			CHECKLIST_ITEM_IDS.client,
			CHECKLIST_ITEM_IDS.defaults,
		]);
		expect(items[0].tour).toBe(steps);
	});

	it("navigates to the matching screen for action items", () => {
		const goTo = vi.fn<(to: ChecklistTarget) => void>();
		const items = buildChecklistItems({ steps: [], goTo });

		const byId = new Map(items.map((item) => [item.id, item]));
		byId.get(CHECKLIST_ITEM_IDS.invoice)?.action?.(items[1], {
			checklist: {} as never,
		});
		byId.get(CHECKLIST_ITEM_IDS.client)?.action?.(items[2], {
			checklist: {} as never,
		});
		byId.get(CHECKLIST_ITEM_IDS.defaults)?.action?.(items[3], {
			checklist: {} as never,
		});

		expect(goTo.mock.calls.map(([to]) => to)).toEqual([
			"/invoices/new",
			"/clients/new",
			"/settings/compliance",
		]);
	});
});
