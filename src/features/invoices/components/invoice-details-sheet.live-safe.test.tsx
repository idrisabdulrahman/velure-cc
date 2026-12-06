// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InvoiceRecord } from "#/features/invoices/types";

/**
 * L1 live-safe: the default-rendered invoice sheet carries no mock/NRS sandbox
 * surface. The mock submission UI stays in the tree behind EINVOICING_ENABLED.
 */

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("#/lib/auth-hook", () => ({
	useUnifiedAuth: () => ({ data: null }),
}));
vi.mock("#/lib/use-delivery-capability", () => ({
	useWorkspaceDeliveryCapability: () => ({
		allowed: true,
		planId: "pro",
		isPending: false,
		isError: false,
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
	vi.unstubAllEnvs();
});

describe("invoice details sheet — mock surface off by default", () => {
	it("renders no MOCK/NRS sandbox surface", async () => {
		const { root } = await renderSheet();
		const text = document.body.textContent ?? "";

		expect(text).not.toMatch(/MOCK/);
		expect(text).not.toMatch(/sandbox/i);
		expect(text).not.toContain("E-invoicing sandbox");
		expect(document.getElementById("mock-submission-scenario")).toBeNull();
		// The tax UI is untouched: the sheet still shows the invoice math.
		expect(text).toContain("VAT");

		await act(async () => root.unmount());
	});

	it("shows the mock surface once the flag is on", async () => {
		vi.stubEnv("VITE_EINVOICING_ENABLED", "true");
		const { root } = await renderSheet();
		const text = document.body.textContent ?? "";

		expect(text).toContain("MOCK SANDBOX");
		expect(document.getElementById("mock-submission-scenario")).not.toBeNull();

		await act(async () => root.unmount());
	});
});
