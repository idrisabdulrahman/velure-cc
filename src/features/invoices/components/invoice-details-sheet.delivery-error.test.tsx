// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InvoiceRecord } from "#/features/invoices/types";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("#/lib/auth-hook", () => ({
	useUnifiedAuth: () => ({ data: null }),
}));
// H-4: a FAILED capability read must not read as "delivery is paid".
const refetch = vi.fn();
vi.mock("#/lib/use-delivery-capability", () => ({
	useWorkspaceDeliveryCapability: () => ({
		allowed: false,
		planId: null,
		isPending: false,
		isError: true,
		refetch,
	}),
}));
vi.mock("#/lib/supabase-session", () => ({
	useSupabaseSession: () => ({ client: null }),
}));
vi.mock("#/features/invoices/components/editor/notes-editor", () => ({
	NotesEditor: () => null,
}));
vi.mock("#/server/data/workspaces", () => ({
	getInvoiceWorkspaceSettings: vi.fn(),
}));
vi.mock("#/server/data/invoices", () => ({
	cancelSchedule: vi.fn(),
	reschedule: vi.fn(),
	correctInvoice: vi.fn(),
	listInvoiceVersions: vi.fn(),
	remove: vi.fn(),
}));

import { InvoiceDetailsSheet } from "./invoice-details-sheet";

const invoice: InvoiceRecord = {
	id: "inv_1",
	token: "tok_1",
	invoiceNumber: "INV-0001",
	customerName: "Acme Ltd",
	currency: "NGN",
	type: "one-time",
	invoiceSize: "A4",
	dateFormat: "ng",
	paymentTermsDays: 14,
	template: "Default",
	issueDate: "2026-01-01",
	dueDate: "2026-01-15",
	status: "draft",
	total: 1000,
	balance: 1000,
	paymentAmount: 0,
	lineItems: [
		{ id: "li_1", name: "Consulting", quantity: 1, price: 1000, unit: "unit" },
	],
	createdAt: Date.UTC(2026, 0, 1),
	updatedAt: Date.UTC(2026, 0, 1),
};

async function renderSheet() {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(
			<QueryClientProvider client={new QueryClient()}>
				<InvoiceDetailsSheet
					open
					onOpenChange={() => undefined}
					invoice={invoice}
					onSave={() => undefined}
				/>
			</QueryClientProvider>,
		);
	});
	return { root };
}

afterEach(() => {
	document.body.innerHTML = "";
	refetch.mockReset();
});

describe("invoice details sheet delivery capability error", () => {
	it("shows a distinct could-not-check state, not the upgrade notice", async () => {
		const { root } = await renderSheet();

		const alert = document.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("Could not check your plan");
		expect(document.body.textContent).not.toContain(
			"Delivery is a paid feature",
		);

		const retry = [...document.querySelectorAll("button")].find(
			(button) => button.textContent?.trim() === "Retry",
		);
		expect(retry).toBeTruthy();
		await act(async () => retry?.click());
		expect(refetch).toHaveBeenCalledTimes(1);

		await act(async () => root.unmount());
	});
});
