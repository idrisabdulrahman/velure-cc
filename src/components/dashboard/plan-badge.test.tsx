// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ status: null as string | null }));

vi.mock("#/lib/use-entitlement", () => ({
	useEntitlement: () => ({ status: state.status }),
}));

import { PlanBadge } from "./plan-badge";

afterEach(() => {
	document.body.innerHTML = "";
});

async function renderBadge() {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(<PlanBadge />);
	});
	return { container, root };
}

describe("dashboard plan badge", () => {
	it("wears a Pro pill for an active paid plan", async () => {
		state.status = "active";
		const { container, root } = await renderBadge();
		expect(container.textContent).toBe("Pro");
		expect(container.querySelector("span")?.getAttribute("title")).toBe(
			"Invoicly Pro plan",
		);
		await act(async () => root.unmount());
	});

	it("wears the same pill for an operator internal account", async () => {
		state.status = "internal";
		const { container, root } = await renderBadge();
		expect(container.textContent).toBe("Pro");
		await act(async () => root.unmount());
	});

	it("never claims Pro while the plan is only on trial", async () => {
		state.status = "trial";
		const { container, root } = await renderBadge();
		expect(container.textContent).toBe("");
		await act(async () => root.unmount());
	});

	it("hides during loading and once the paid period lapses", async () => {
		for (const status of [null, "expired"]) {
			state.status = status;
			const { container, root } = await renderBadge();
			expect(container.textContent).toBe("");
			await act(async () => root.unmount());
		}
	});
});
