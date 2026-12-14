// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoiceRecord } from "../types";

/**
 * Edit mode: the composer accepts an existing DRAFT invoice (`initialInvoice`),
 * prefills it, and persists UPDATES to that row instead of creating a second
 * invoice. Issued invoices never reach this path (gated by `isInvoiceIssued` in
 * the list route).
 */

const hoisted = vi.hoisted(() => ({
	autosaveDraft: vi.fn(),
	createDraft: vi.fn(),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("#/lib/auth-hook", () => ({
	useUnifiedAuth: () => ({ data: { user: { id: "user-1" } } }),
}));
vi.mock("#/lib/supabase-session", () => ({
	useSupabaseSession: () => ({ client: {} }),
}));
vi.mock("#/server/data/clients", () => ({
	listClients: vi.fn(async () => []),
	createClient: vi.fn(async () => "client-1"),
}));
vi.mock("#/server/data/workspaces", () => ({
	getInvoiceWorkspaceSettings: vi.fn(async () => undefined),
}));
vi.mock("#/server/data/products", () => ({
	searchProducts: vi.fn(async () => []),
}));
vi.mock("#/server/data/invoices", () => ({
	autosaveDraft: hoisted.autosaveDraft,
	createDraft: hoisted.createDraft,
	getTemplateDefaults: vi.fn(async () => undefined),
	list: vi.fn(async () => []),
	saveTemplateDefaults: vi.fn(),
}));
vi.mock("./editor/notes-editor", () => ({
	NotesEditor: () => null,
}));

import { CreateInvoicePanel } from "./create-invoice-panel";

const invoice: InvoiceRecord = {
	id: "invoice-edit-1",
	token: "pub-edit-1",
	documentType: "standard",
	invoiceNumber: "INV-2026-000042",
	customerId: "client-1",
	customerName: "Acme Ltd",
	currency: "NGN",
	type: "one-time",
	invoiceSize: "A4",
	dateFormat: "ng",
	paymentTermsDays: 14,
	template: "Default NG",
	issueDate: "2026-01-05",
	dueDate: "2026-01-19",
	status: "draft",
	total: 1075,
	balance: 1075,
	paymentAmount: 0,
	paymentDetails: "Bank: Zenith",
	notes: "Thanks for your business",
	lineItems: [
		{
			id: "li-1",
			name: "Consulting",
			quantity: 2,
			price: 500,
			unit: "hrs",
			vatCategory: "standard",
			classificationCode: "100",
		},
	],
	compliance: {
		seller: {
			legalName: "Invoicly Studio",
			email: "hello@invoicly.cv",
			taxId: "1234567890",
		},
		buyer: { legalName: "Acme Ltd", email: "billing@acme.test" },
		placeOfSupply: "NG",
		taxRuleSetVersion: "ng-2026.1",
		taxTreatment: "exclusive_rate",
		taxRate: 7.5,
		taxLabel: "VAT",
		taxLines: [],
		warnings: [],
		templateVariant: "default_ng",
		subtotal: 1000,
		totalTax: 75,
		withholding: {
			mode: "rule_based",
			category: "none",
			recipientEntityType: "corporate",
			recipientResidency: "resident",
			rate: 0,
			amount: 0,
			ruleVersion: "v1",
			manualOverride: false,
		},
		withholdingTaxPreset: "none",
		withholdingTaxLabel: "WHT",
		withholdingTaxRate: 0,
		withholdingTaxAmount: 0,
		netPayable: 1075,
		grandTotal: 1075,
	},
	createdAt: 1,
	updatedAt: 1,
};

function deferred() {
	let resolve!: (value: unknown) => void;
	const promise = new Promise((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

let container: HTMLDivElement;
let root: Root;

async function flush() {
	for (let i = 0; i < 8; i += 1) {
		await act(async () => {
			await Promise.resolve();
		});
	}
}

beforeEach(() => {
	vi.useFakeTimers();
	hoisted.autosaveDraft.mockReset();
	hoisted.createDraft.mockReset();
	hoisted.autosaveDraft.mockResolvedValue({
		id: invoice.id,
		invoiceNumber: invoice.invoiceNumber,
	});
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => {
		root.unmount();
	});
	vi.useRealTimers();
	document.body.innerHTML = "";
});

async function renderEditor() {
	await act(async () => {
		root.render(
			<QueryClientProvider client={new QueryClient()}>
				<CreateInvoicePanel initialInvoice={invoice} />
			</QueryClientProvider>,
		);
	});
	await flush();
}

describe("invoice composer in edit mode", () => {
	it("prefills the invoice number, customer and line items", async () => {
		await renderEditor();

		expect(container.textContent).toContain(invoice.invoiceNumber);
		expect(container.textContent).toContain("Acme Ltd");

		const descriptions = container.querySelectorAll<HTMLInputElement>(
			'input[id^="invoice-line-description-"]',
		);
		expect([...descriptions].map((input) => input.value)).toEqual([
			"Consulting",
		]);
		const quantities = container.querySelectorAll<HTMLInputElement>(
			'input[aria-label^="Quantity for line item"]',
		);
		expect(quantities[0]?.value).toBe("2");
	});

	it("shows Save changes instead of the create/issue actions", async () => {
		await renderEditor();

		expect(
			container.querySelector('[data-testid="invoice-save-changes"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="invoice-save-draft"]'),
		).toBeNull();
		expect(
			[...container.querySelectorAll("button")].some(
				(button) => button.textContent?.trim() === "Preview invoice",
			),
		).toBe(false);
	});

	it("saves changes by updating the existing invoice id, never creating", async () => {
		await renderEditor();
		hoisted.autosaveDraft.mockClear();

		// Opening the editor must not write a no-op update.
		expect(hoisted.autosaveDraft).not.toHaveBeenCalled();

		const quantity = container.querySelector<HTMLInputElement>(
			'input[aria-label^="Quantity for line item"]',
		);
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(quantity, "5");
			quantity?.dispatchEvent(new Event("input", { bubbles: true }));
		});

		const saveChanges = container.querySelector<HTMLButtonElement>(
			'[data-testid="invoice-save-changes"]',
		);
		expect(saveChanges).not.toBeNull();

		await act(async () => {
			saveChanges?.click();
		});
		await flush();

		expect(hoisted.autosaveDraft).toHaveBeenCalledTimes(1);
		const args = hoisted.autosaveDraft.mock.calls[0][2];
		expect(args.id).toBe(invoice.id);
		expect(args.invoiceNumber).toBe(invoice.invoiceNumber);
		expect(args.lineItems[0].quantity).toBe(5);
		expect(hoisted.createDraft).not.toHaveBeenCalled();
	});

	it("persists an edit to the existing row on autosave", async () => {
		await renderEditor();

		const inFlight = deferred();
		hoisted.autosaveDraft.mockClear();
		hoisted.autosaveDraft.mockImplementation(() => inFlight.promise);

		const quantity = container.querySelector<HTMLInputElement>(
			'input[aria-label^="Quantity for line item"]',
		);
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(quantity, "3");
			quantity?.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await act(async () => {
			await vi.advanceTimersByTimeAsync(1200);
		});
		await flush();

		expect(hoisted.autosaveDraft).toHaveBeenCalledTimes(1);
		const args = hoisted.autosaveDraft.mock.calls[0][2];
		expect(args.id).toBe(invoice.id);
		expect(args.lineItems[0].quantity).toBe(3);

		await act(async () => {
			inFlight.resolve({
				id: invoice.id,
				invoiceNumber: invoice.invoiceNumber,
			});
		});
		await flush();
		expect(hoisted.createDraft).not.toHaveBeenCalled();
	});
});
