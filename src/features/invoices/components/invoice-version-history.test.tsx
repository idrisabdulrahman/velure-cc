// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Supabase } from "#/server/data/workspaces";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("#/server/data/invoices", () => ({ listInvoiceVersions: vi.fn() }));

import { listInvoiceVersions } from "#/server/data/invoices";
import { InvoiceVersionHistory } from "./invoice-version-history";

const listVersionsMock = vi.mocked(listInvoiceVersions);
const client = {} as unknown as Supabase;

function storedInvoice(version: number) {
	return {
		id: "inv_1",
		token: "tok_1",
		invoiceNumber: "INV-2026-0001",
		customerName: version >= 2 ? "Acme Holdings" : "Acme Ltd",
		customerPoNumber: "PO-9",
		currency: "NGN",
		type: "one-time" as const,
		invoiceSize: "A4" as const,
		dateFormat: "ng" as const,
		paymentTermsDays: 14,
		template: "Default",
		issueDate: "2026-01-01",
		dueDate: "2026-01-15",
		status: "unpaid" as const,
		total: 1000,
		balance: 1000,
		paymentAmount: 0,
		lineItems: [{ id: "li_1", name: "Consulting", quantity: 1, price: 1000 }],
		version,
		createdAt: Date.UTC(2026, 0, 1),
		updatedAt: Date.UTC(2026, 0, 1),
	};
}

function versionSummary(version: number) {
	return {
		version,
		reason: version >= 2 ? "Corrected the legal name" : "Initial issue",
		actorId: "user_1",
		actorType: "user" as const,
		createdAt: Date.UTC(2026, 0, version),
		invoice: storedInvoice(version),
	};
}

async function flush() {
	for (let i = 0; i < 3; i += 1) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

async function render(currentVersion = 2) {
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
				<InvoiceVersionHistory
					invoiceId="inv_1"
					currentVersion={currentVersion}
					client={client}
					userId="user_1"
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

describe("InvoiceVersionHistory", () => {
	it("reads the workspace versions and lists them newest first", async () => {
		listVersionsMock.mockResolvedValue([
			versionSummary(2) as never,
			versionSummary(1) as never,
		]);
		const { root } = await render();

		expect(listVersionsMock).toHaveBeenCalledWith(client, "user_1", "inv_1");
		const text = document.body.textContent ?? "";
		expect(text).toContain("Version 2");
		expect(text).toContain("Version 1");
		expect(text.indexOf("Version 2")).toBeLessThan(text.indexOf("Version 1"));
		expect(text).toContain("Current");
		expect(text).toContain("Superseded");
		expect(text).toContain("Corrected the legal name");
		// The stored superseded document is viewable read-only.
		expect(text).toContain("Acme Ltd");
		expect(text).toContain("Acme Holdings");

		await act(async () => root.unmount());
	});

	it("shows an empty state before the first correction", async () => {
		listVersionsMock.mockResolvedValue([]);
		const { root } = await render(1);

		expect(document.body.textContent).toContain("No corrections yet");

		await act(async () => root.unmount());
	});

	it("surfaces a read failure without leaking details", async () => {
		listVersionsMock.mockRejectedValue(new Error('relation "x" failed'));
		const { root } = await render();

		const alert = document.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("Could not load the version history");
		expect(alert?.textContent).not.toContain("relation");

		await act(async () => root.unmount());
	});

	it("gives every version summary a visible expand affordance", async () => {
		listVersionsMock.mockResolvedValue([
			versionSummary(2) as never,
			versionSummary(1) as never,
		]);
		const { root } = await render();

		const summaries = [...document.querySelectorAll("summary")];
		expect(summaries.length).toBe(2);
		for (const summary of summaries) {
			const chevron = summary.querySelector('svg[aria-hidden="true"]');
			expect(chevron, "summary must show a disclosure chevron").not.toBeNull();
			expect(chevron?.getAttribute("class")).toContain("group-open:rotate-180");
		}

		await act(async () => root.unmount());
	});
});
