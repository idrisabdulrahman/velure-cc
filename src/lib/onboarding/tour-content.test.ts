import { describe, expect, it, vi } from "vitest";
import {
	buildChecklistItems,
	buildFlowTourSteps,
	buildTourSteps,
	CHECKLIST_ITEM_IDS,
	type ChecklistTarget,
	GUIDED_FLOW_ANCHORS,
	seedChecklistProgress,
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
			"/settings",
		]);
	});

	it("opens the in-place sheets when a flow host is available", () => {
		const goTo = vi.fn<(to: ChecklistTarget) => void>();
		const openFlow = vi.fn<(flow: "invoice" | "client") => void>();
		const items = buildChecklistItems({ steps: [], goTo, openFlow });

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

		expect(openFlow.mock.calls.map(([flow]) => flow)).toEqual([
			"invoice",
			"client",
		]);
		// The defaults step still navigates to the editable General settings page.
		expect(goTo.mock.calls.map(([to]) => to)).toEqual(["/settings"]);
	});
});

describe("buildFlowTourSteps", () => {
	it("keeps only the anchors that are on screen", () => {
		const resolve = (selector: string) =>
			selector === GUIDED_FLOW_ANCHORS.invoiceAddItem ? null : element;

		const steps = buildFlowTourSteps("invoice", resolve);

		expect(steps).toHaveLength(2);
		expect(
			steps.some(
				(step) => step.popover?.title === "Add what you are charging for",
			),
		).toBe(false);
	});

	it("returns nothing until a surface has rendered", () => {
		expect(buildFlowTourSteps("client", () => null)).toEqual([]);
	});

	it("gives every flow a title and description per step", () => {
		for (const flow of ["invoice", "client", "defaults"] as const) {
			const steps = buildFlowTourSteps(flow, () => element);
			expect(steps.length).toBeGreaterThan(0);
			expect(
				steps.every((step) => step.popover?.title && step.popover.description),
				flow,
			).toBe(true);
		}
	});
});

describe("seedChecklistProgress", () => {
	it("pre-completes the tour item once the tour has been seen", () => {
		expect(seedChecklistProgress([], true)).toEqual([CHECKLIST_ITEM_IDS.tour]);
	});

	it("keeps other progress and never duplicates the tour item", () => {
		expect(seedChecklistProgress([CHECKLIST_ITEM_IDS.client], true)).toEqual([
			CHECKLIST_ITEM_IDS.client,
			CHECKLIST_ITEM_IDS.tour,
		]);
		expect(
			seedChecklistProgress(
				[CHECKLIST_ITEM_IDS.tour, CHECKLIST_ITEM_IDS.invoice],
				true,
			),
		).toEqual([CHECKLIST_ITEM_IDS.tour, CHECKLIST_ITEM_IDS.invoice]);
	});

	it("leaves progress untouched before the tour has run", () => {
		expect(seedChecklistProgress([CHECKLIST_ITEM_IDS.client], false)).toEqual([
			CHECKLIST_ITEM_IDS.client,
		]);
		expect(seedChecklistProgress([], false)).toEqual([]);
	});

	it("does not mutate the input array", () => {
		const input = [CHECKLIST_ITEM_IDS.client];
		const seeded = seedChecklistProgress(input, true);
		expect(input).toEqual([CHECKLIST_ITEM_IDS.client]);
		expect(seeded).not.toBe(input);
	});
});
