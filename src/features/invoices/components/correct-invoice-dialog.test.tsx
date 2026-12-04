// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoiceRecord } from "#/features/invoices/types";
import type { Supabase } from "#/server/data/workspaces";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("#/server/data/invoices", () => ({ correctInvoice: vi.fn() }));
vi.mock("#/components/ui/use-toast", () => ({ toast: vi.fn() }));

import { correctInvoice } from "#/server/data/invoices";
import { CorrectInvoiceDialog } from "./correct-invoice-dialog";

const correctInvoiceMock = vi.mocked(correctInvoice);
const client = {} as unknown as Supabase;
const onCorrected = vi.fn();

const issuedInvoice: InvoiceRecord = {
	id: "inv_1",
	token: "tok_1",
	invoiceNumber: "INV-2026-0001",
	customerName: "Acme Ltd",
	customerPoNumber: "PO-9",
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
	version: 1,
	createdAt: Date.UTC(2026, 0, 1),
	updatedAt: Date.UTC(2026, 0, 1),
};

function controlFor(labelText: string): HTMLElement | null {
	const label = [...document.querySelectorAll("label")].find(
		(candidate) => candidate.textContent?.trim() === labelText,
	);
	const id = label?.getAttribute("for");
	return id ? document.getElementById(id) : null;
}

function setNativeValue(
	element: HTMLInputElement | HTMLTextAreaElement,
	value: string,
) {
	const proto =
		element instanceof HTMLTextAreaElement
			? HTMLTextAreaElement.prototype
			: HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	setter?.call(element, value);
	element.dispatchEvent(new Event("input", { bubbles: true }));
}

function buttonByText(text: string): HTMLButtonElement | undefined {
	return [...document.querySelectorAll("button")].find((button) =>
		button.textContent?.includes(text),
	) as HTMLButtonElement | undefined;
}

async function flush() {
	for (let i = 0; i < 3; i += 1) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

async function render() {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(
			<CorrectInvoiceDialog
				invoice={issuedInvoice}
				client={client}
				userId="user_1"
				onCorrected={onCorrected}
			/>,
		);
	});
	return { root };
}

beforeEach(() => {
	correctInvoiceMock.mockReset();
	onCorrected.mockReset();
});

afterEach(() => {
	document.body.innerHTML = "";
	vi.clearAllMocks();
});

describe("CorrectInvoiceDialog", () => {
	it("shows a trigger but no form until opened", async () => {
		const { root } = await render();

		expect(buttonByText("Correct invoice")).toBeDefined();
		expect(document.querySelector('[role="dialog"]')).toBeNull();
		expect(controlFor("Reason for the correction")).toBeNull();

		await act(async () => root.unmount());
	});

	it("requires a reason before calling the server", async () => {
		const { root } = await render();

		await act(async () => {
			buttonByText("Correct invoice")?.click();
		});
		await flush();
		expect(document.querySelector('[role="dialog"]')).not.toBeNull();

		await act(async () => {
			buttonByText("Save correction")?.click();
		});
		await flush();

		expect(document.body.textContent).toContain(
			"A correction reason is required.",
		);
		expect(correctInvoiceMock).not.toHaveBeenCalled();

		await act(async () => root.unmount());
	});

	it("sends only the whitelisted, non-money fields and reports the new version", async () => {
		correctInvoiceMock.mockResolvedValue({
			version: 2,
			correctedAt: 1_700_000,
		});
		const { root } = await render();

		await act(async () => {
			buttonByText("Correct invoice")?.click();
		});
		await flush();

		await act(async () => {
			setNativeValue(
				controlFor("Customer name") as HTMLInputElement,
				"Acme Holdings",
			);
			setNativeValue(
				controlFor("Reason for the correction") as HTMLInputElement,
				"Wrong legal name",
			);
		});

		await act(async () => {
			buttonByText("Save correction")?.click();
		});
		await flush();

		expect(correctInvoiceMock).toHaveBeenCalledTimes(1);
		const [passedClient, passedUserId, args] = correctInvoiceMock.mock.calls[0];
		expect(passedClient).toBe(client);
		expect(passedUserId).toBe("user_1");
		expect(args).toMatchObject({
			id: "inv_1",
			reason: "Wrong legal name",
			customerName: "Acme Holdings",
		});
		// Money, numbering, tenancy and the buyer email are unreachable here.
		expect(args).not.toHaveProperty("lineItems");
		expect(args).not.toHaveProperty("compliance");
		expect(args).not.toHaveProperty("currency");
		expect(args).not.toHaveProperty("invoiceNumber");
		expect(JSON.stringify(args)).not.toContain("email");

		expect(onCorrected).toHaveBeenCalledTimes(1);
		const corrected = onCorrected.mock.calls[0][0] as InvoiceRecord;
		expect(corrected.customerName).toBe("Acme Holdings");
		expect(corrected.version).toBe(2);
		expect(corrected.correctedAt).toBe(1_700_000);
		expect(document.querySelector('[role="dialog"]')).toBeNull();

		await act(async () => root.unmount());
	});

	it("translates a not-issued refusal instead of leaking the server code", async () => {
		correctInvoiceMock.mockRejectedValue(
			new Error("INVOICE_NOT_ISSUED: only issued invoices are corrected"),
		);
		const { root } = await render();

		await act(async () => {
			buttonByText("Correct invoice")?.click();
		});
		await flush();
		await act(async () => {
			setNativeValue(
				controlFor("Reason for the correction") as HTMLInputElement,
				"Attempt",
			);
		});
		await act(async () => {
			buttonByText("Save correction")?.click();
		});
		await flush();

		expect(document.body.textContent).toContain("issued invoice");
		expect(document.body.textContent).not.toContain("INVOICE_NOT_ISSUED");
		expect(onCorrected).not.toHaveBeenCalled();

		await act(async () => root.unmount());
	});
});
