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

const issuedInvoice: InvoiceRecord = {
	id: "inv_issued",
	token: "tok_1",
	invoiceNumber: "INV-2026-0042",
	customerName: "Acme Ltd",
	currency: "NGN",
	type: "one-time",
	invoiceSize: "A4",
	dateFormat: "ng",
	paymentTermsDays: 14,
	template: "Default",
	issueDate: "2026-01-01",
	dueDate: "2026-01-15",
	status: "unpaid",
	total: 1000,
	balance: 1000,
	paymentAmount: 0,
	lineItems: [{ id: "li_1", name: "Consulting", quantity: 1, price: 1000 }],
	// Marked sent = issued, but never delivered.
	lifecycle: { sentAt: Date.now() - 60_000 },
	version: 1,
	createdAt: Date.now() - 60_000,
	updatedAt: Date.now() - 60_000,
};

async function flush() {
	for (let i = 0; i < 3; i += 1) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

async function renderSheet(invoice: InvoiceRecord) {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(
			<QueryClientProvider
				client={
					new QueryClient({ defaultOptions: { queries: { retry: false } } })
				}
			>
				<InvoiceDetailsSheet
					open
					onOpenChange={() => undefined}
					invoice={invoice}
					onSave={() => undefined}
				/>
			</QueryClientProvider>,
		);
	});
	await flush();
	return { root };
}

afterEach(() => {
	document.body.innerHTML = "";
	vi.clearAllMocks();
});

describe("invoice details sheet corrections mount", () => {
	it("mounts the correction, history and grace-delete controls for an issued invoice", async () => {
		const { root } = await renderSheet(issuedInvoice);

		const text = document.body.textContent ?? "";
		expect(text).toContain("Corrections & history");
		expect(text).toContain("Correct invoice");
		expect(text).toContain("Version history");
		expect(text).toContain("Delete invoice");

		await act(async () => root.unmount());
	});

	it("keeps the M2 share controls intact alongside the correction mount", async () => {
		const { root } = await renderSheet(issuedInvoice);

		const text = document.body.textContent ?? "";
		expect(text).toContain("Share");
		expect(
			document.getElementById("invoice-share-recipient-email"),
		).not.toBeNull();
		expect(
			document.querySelector('a[aria-label="Share on WhatsApp"]'),
		).not.toBeNull();

		await act(async () => root.unmount());
	});

	it("does not mount the correction controls for a draft", async () => {
		const { root } = await renderSheet({
			...issuedInvoice,
			status: "draft",
			lifecycle: undefined,
			token: "",
		});

		const text = document.body.textContent ?? "";
		expect(text).not.toContain("Corrections & history");
		expect(text).not.toContain("Correct invoice");

		await act(async () => root.unmount());
	});
});
