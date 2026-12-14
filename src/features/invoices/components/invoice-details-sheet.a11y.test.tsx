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
// M2: the Share section is entitlement-gated. This suite pins label association,
// so present a workspace whose delivery capability is granted.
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
	// M3b: the correction components import these; the issued test renders them,
	// but the draft test never does — the module mock must still expose them.
	correctInvoice: vi.fn(),
	listInvoiceVersions: vi.fn(),
	remove: vi.fn(),
}));

import { InvoiceDetailsSheet } from "./invoice-details-sheet";

const draftInvoice: InvoiceRecord = {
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

const issuedInvoice: InvoiceRecord = {
	...draftInvoice,
	status: "unpaid",
	lifecycle: { sentAt: Date.UTC(2026, 0, 2) },
	version: 1,
};

async function renderSheet(
	invoice: InvoiceRecord = draftInvoice,
	onEditDraft?: (invoiceId: string) => void,
) {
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
					onEditDraft={onEditDraft}
				/>
			</QueryClientProvider>,
		);
	});
	return { container, root };
}

afterEach(() => {
	document.body.innerHTML = "";
});

describe("invoice details sheet label association", () => {
	it("associates every visible label with an existing control", async () => {
		const { root } = await renderSheet();

		const labels = [...document.querySelectorAll("label[for]")];
		expect(labels.length).toBeGreaterThan(0);

		for (const label of labels) {
			const target = label.getAttribute("for");
			expect(target).toBeTruthy();
			const control = document.getElementById(target as string);
			expect(
				control,
				`label "${label.textContent}" -> #${target}`,
			).not.toBeNull();
		}

		await act(async () => root.unmount());
	});

	it("points the download control at the PDF endpoint, not the no-op page param", async () => {
		const { root } = await renderSheet();

		// The control is labelled "Download invoice PDF", so it must actually
		// download. The public page ignores `?download=1`; the real attachment
		// lives at this endpoint (the public page uses the same URL).
		const link = document.querySelector<HTMLAnchorElement>(
			'a[aria-label="Download invoice PDF"]',
		);
		expect(link).not.toBeNull();
		expect(link?.getAttribute("href")).toBe(
			`/api/invoice/download/${encodeURIComponent(draftInvoice.token)}`,
		);
		expect(link?.getAttribute("href")).not.toContain("?download=1");

		await act(async () => root.unmount());
	});
});

describe("invoice details sheet draft surface", () => {
	it("renders the draft read-only and hands editing to the composer", async () => {
		const onEditDraft = vi.fn();
		const { root } = await renderSheet(draftInvoice, onEditDraft);

		const text = document.body.textContent ?? "";
		// The document is read back…
		expect(text).toContain("INV-0001");
		expect(text).toContain("Acme Ltd");
		expect(text).toContain("Consulting");
		expect(text).toContain("Nigeria compliance");
		expect(text).toContain("Line items");

		// …with no inline document editor or old footer.
		expect(document.querySelector("input.pr-9")).toBeNull();
		expect(text).not.toContain("Save invoice");
		expect(text).not.toContain("Add line item");
		expect(text).not.toContain("Review compliance settings");

		// A single action opens the full composer for this draft.
		const edit = [...document.querySelectorAll("button")].find(
			(button) => button.textContent?.trim() === "Edit invoice",
		);
		expect(edit).toBeTruthy();
		await act(async () => edit?.click());
		expect(onEditDraft).toHaveBeenCalledWith("inv_1");

		await act(async () => root.unmount());
	});
});

describe("invoice details sheet issued surface", () => {
	it("gives each date picker on the issued editor a unique input id", async () => {
		const { root } = await renderSheet(issuedInvoice);

		const dateInputs = [
			...document.querySelectorAll<HTMLInputElement>("input.pr-9"),
		];
		expect(dateInputs.length).toBeGreaterThanOrEqual(2);

		const ids = dateInputs.map((input) => input.id).filter(Boolean);
		expect(ids.length).toBe(dateInputs.length);
		expect(new Set(ids).size).toBe(ids.length);

		// The visible "Issue date" / "Due date" labels must resolve to the pickers.
		const dateLabels = [...document.querySelectorAll("label[for]")].filter(
			(label) =>
				["Issue date", "Due date"].includes(label.textContent?.trim() ?? ""),
		);
		expect(dateLabels).toHaveLength(2);
		const labeledInputs = dateLabels.map((label) =>
			document.getElementById(label.getAttribute("for") as string),
		);
		for (const input of labeledInputs) {
			expect(input?.className).toContain("pr-9");
		}
		expect(new Set(labeledInputs.map((input) => input?.id)).size).toBe(2);

		await act(async () => root.unmount());
	});
});
