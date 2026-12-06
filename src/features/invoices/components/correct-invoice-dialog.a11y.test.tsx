// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InvoiceRecord } from "#/features/invoices/types";
import type { Supabase } from "#/server/data/workspaces";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("#/server/data/invoices", () => ({ correctInvoice: vi.fn() }));
vi.mock("#/components/ui/use-toast", () => ({ toast: vi.fn() }));

import { CorrectInvoiceDialog } from "./correct-invoice-dialog";

const client = {} as unknown as Supabase;

const issuedInvoice: InvoiceRecord = {
	id: "inv_1",
	token: "tok_1",
	invoiceNumber: "INV-2026-0001",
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
	version: 1,
	createdAt: Date.UTC(2026, 0, 1),
	updatedAt: Date.UTC(2026, 0, 1),
};

async function flush() {
	for (let i = 0; i < 3; i += 1) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

async function renderOpenDialog() {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(
			<CorrectInvoiceDialog
				invoice={issuedInvoice}
				client={client}
				userId="user_1"
				onCorrected={() => undefined}
			/>,
		);
	});
	const trigger = [...document.querySelectorAll("button")].find((button) =>
		button.textContent?.includes("Correct invoice"),
	) as HTMLButtonElement | undefined;
	await act(async () => trigger?.click());
	await flush();
	return { root };
}

afterEach(() => {
	document.body.innerHTML = "";
	vi.clearAllMocks();
});

describe("CorrectInvoiceDialog accessibility and responsive contract", () => {
	it("labels every control and names the dialog", async () => {
		const { root } = await renderOpenDialog();

		const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
		expect(dialog).not.toBeNull();

		const labelledBy = dialog?.getAttribute("aria-labelledby");
		expect(labelledBy).toBeTruthy();
		expect(
			document.getElementById(labelledBy as string)?.textContent,
		).toContain("Correct INV-2026-0001");

		const labels = [...(dialog?.querySelectorAll("label[for]") ?? [])];
		expect(labels.length).toBeGreaterThanOrEqual(6);
		for (const label of labels) {
			const target = label.getAttribute("for");
			expect(target).toBeTruthy();
			expect(
				document.getElementById(target as string),
				`label "${label.textContent}" -> #${target}`,
			).not.toBeNull();
		}

		await act(async () => root.unmount());
	});

	it("marks the reason field as required", async () => {
		const { root } = await renderOpenDialog();

		const reasonLabel = [...document.querySelectorAll("label[for]")].find(
			(label) => label.textContent?.trim() === "Reason for the correction",
		);
		const reason = document.getElementById(
			reasonLabel?.getAttribute("for") as string,
		);
		expect(reason?.getAttribute("aria-required")).toBe("true");
		expect((reason as HTMLInputElement)?.required).toBe(true);

		await act(async () => root.unmount());
	});

	it("marks only the reason field invalid and points it at the error", async () => {
		const { root } = await renderOpenDialog();

		const form = document.querySelector("form");
		await act(async () => {
			form?.dispatchEvent(
				new Event("submit", { bubbles: true, cancelable: true }),
			);
		});
		await flush();

		const reasonLabel = [...document.querySelectorAll("label[for]")].find(
			(label) => label.textContent?.trim() === "Reason for the correction",
		);
		const reason = document.getElementById(
			reasonLabel?.getAttribute("for") as string,
		);
		const alert = document.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("reason is required");
		expect(reason?.getAttribute("aria-invalid")).toBe("true");
		expect(reason?.getAttribute("aria-describedby")).toBe(alert?.id);

		// The other controls are not marked invalid by a reason error.
		const otherInvalid = [
			...document.querySelectorAll("[aria-invalid='true']"),
		].filter((element) => element !== reason);
		expect(otherInvalid).toHaveLength(0);

		await act(async () => root.unmount());
	});

	it("sizes itself for a 320px viewport and stacks the fields on small screens", async () => {
		const { root } = await renderOpenDialog();

		const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
		// A viewport-relative width with a 12px gutter keeps the dialog usable at
		// 320/375/414; the capped max width handles 768 and up.
		expect(dialog?.className).toContain("w-[calc(100vw-24px)]");
		expect(dialog?.className).toContain("max-w-lg");
		const grid = dialog?.querySelector<HTMLElement>(".grid");
		expect(grid?.className).toContain("sm:grid-cols-2");

		await act(async () => root.unmount());
	});
});
