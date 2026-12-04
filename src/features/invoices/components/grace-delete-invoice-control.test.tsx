// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoiceRecord } from "#/features/invoices/types";
import type { Supabase } from "#/server/data/workspaces";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("#/server/data/invoices", () => ({ remove: vi.fn() }));

import { remove } from "#/server/data/invoices";
import {
	GraceDeleteInvoiceControl,
	isDeliveredForGraceDelete,
} from "./grace-delete-invoice-control";

const removeMock = vi.mocked(remove);
const client = {} as unknown as Supabase;
const onDeleted = vi.fn();
const NOW = Date.now();

function invoice(overrides: Partial<InvoiceRecord> = {}): InvoiceRecord {
	return {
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
		// Marked sent (issued) but never delivered: the eligible case.
		lifecycle: { sentAt: NOW - 60_000 },
		createdAt: NOW - 60_000,
		updatedAt: NOW - 60_000,
		...overrides,
	};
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

async function render(value: InvoiceRecord) {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(
			<GraceDeleteInvoiceControl
				invoice={value}
				client={client}
				userId="user_1"
				onDeleted={onDeleted}
			/>,
		);
	});
	return { root };
}

beforeEach(() => {
	removeMock.mockReset();
	onDeleted.mockReset();
});

afterEach(() => {
	document.body.innerHTML = "";
	vi.clearAllMocks();
});

describe("isDeliveredForGraceDelete", () => {
	it("treats a sent-only lifecycle as never delivered", () => {
		expect(isDeliveredForGraceDelete(invoice())).toBe(false);
	});

	it("treats an email delivery or a distinct delivery stamp as delivered", () => {
		expect(
			isDeliveredForGraceDelete(
				invoice({ lifecycle: { sentAt: NOW - 60_000, emailDeliveredAt: NOW } }),
			),
		).toBe(true);
		expect(isDeliveredForGraceDelete(invoice({ deliveredAt: NOW }))).toBe(true);
		// The mapped delivered_at may equal sentAt; that is still just "sent".
		expect(
			isDeliveredForGraceDelete(
				invoice({
					deliveredAt: NOW - 60_000,
					lifecycle: { sentAt: NOW - 60_000 },
				}),
			),
		).toBe(false);
	});
});

describe("GraceDeleteInvoiceControl eligibility", () => {
	it("offers the control for a never-delivered issued invoice inside the window", async () => {
		const { root } = await render(invoice());
		expect(buttonByText("Delete invoice")).toBeDefined();
		await act(async () => root.unmount());
	});

	it("never offers it for a delivered invoice", async () => {
		const { root } = await render(
			invoice({ lifecycle: { sentAt: NOW - 60_000, emailDeliveredAt: NOW } }),
		);
		expect(buttonByText("Delete invoice")).toBeUndefined();
		await act(async () => root.unmount());
	});

	it("never offers it for a paid invoice", async () => {
		const { root } = await render(invoice({ paymentAmount: 500 }));
		expect(buttonByText("Delete invoice")).toBeUndefined();
		await act(async () => root.unmount());
	});

	it("never offers it once the 24-hour window has passed", async () => {
		const { root } = await render(
			invoice({ createdAt: NOW - 25 * 60 * 60 * 1000 }),
		);
		expect(buttonByText("Delete invoice")).toBeUndefined();
		await act(async () => root.unmount());
	});

	it("never offers it for a draft", async () => {
		const { root } = await render(
			invoice({ status: "draft", lifecycle: undefined }),
		);
		expect(buttonByText("Delete invoice")).toBeUndefined();
		await act(async () => root.unmount());
	});
});

describe("GraceDeleteInvoiceControl delete flow", () => {
	it("confirms before deleting and reports success", async () => {
		removeMock.mockResolvedValue({ ok: true });
		const { root } = await render(invoice());

		await act(async () => {
			buttonByText("Delete invoice")?.click();
		});
		await flush();
		expect(document.body.textContent).toContain("This cannot be undone");

		await act(async () => {
			buttonByText("Delete permanently")?.click();
		});
		await flush();

		expect(removeMock).toHaveBeenCalledWith(client, "user_1", "inv_1");
		expect(onDeleted).toHaveBeenCalledTimes(1);

		await act(async () => root.unmount());
	});

	it("translates a server refusal instead of showing the raw code", async () => {
		removeMock.mockRejectedValue(
			new Error(
				"INVOICE_DELETE_DELIVERED: a delivered invoice cannot be deleted",
			),
		);
		const { root } = await render(invoice());

		await act(async () => {
			buttonByText("Delete invoice")?.click();
		});
		await flush();
		await act(async () => {
			buttonByText("Delete permanently")?.click();
		});
		await flush();

		const alert = document.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("was delivered");
		expect(alert?.textContent).not.toContain("INVOICE_DELETE_DELIVERED");
		expect(onDeleted).not.toHaveBeenCalled();

		await act(async () => root.unmount());
	});
});
