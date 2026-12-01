// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { createClient, toast, onOpenChange, onCreated } = vi.hoisted(() => ({
	createClient: vi.fn(),
	toast: vi.fn(),
	onOpenChange: vi.fn(),
	onCreated: vi.fn(),
}));

vi.mock("#/lib/auth-hook", () => ({
	useUnifiedAuth: () => ({ data: { user: { id: "user-1" } } }),
}));
vi.mock("#/lib/supabase-session", () => ({
	useSupabaseSession: () => ({ client: { fake: "supabase" } }),
}));
vi.mock("#/lib/use-entitlement", () => ({ useCanWrite: () => true }));
vi.mock("#/server/data/clients", () => ({ createClient }));
vi.mock("#/components/ui/use-toast", () => ({ toast }));

import {
	QuickAddClientSheet,
	validateQuickAddClient,
} from "./quick-add-client-sheet";

// Radix Dialog expects these in jsdom.
if (!("ResizeObserver" in globalThis)) {
	(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}
if (!window.matchMedia) {
	window.matchMedia = (() => ({
		matches: false,
		media: "",
		addEventListener() {},
		removeEventListener() {},
		addListener() {},
		removeListener() {},
		dispatchEvent() {
			return false;
		},
	})) as typeof window.matchMedia;
}

function setInputValue(input: HTMLInputElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(
		window.HTMLInputElement.prototype,
		"value",
	)?.set;
	setter?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function renderSheet() {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	await act(async () => {
		root.render(
			<QuickAddClientSheet
				open
				onOpenChange={onOpenChange}
				onCreated={onCreated}
			/>,
		);
	});
	return { container, root };
}

afterEach(() => {
	document.body.innerHTML = "";
	createClient.mockReset();
	toast.mockReset();
	onOpenChange.mockReset();
	onCreated.mockReset();
});

describe("validateQuickAddClient", () => {
	it("requires a name and treats email as optional", () => {
		expect(validateQuickAddClient({ name: "", email: "" })).toEqual({
			nameError: "Client name is required",
			emailError: "",
			isValid: false,
		});
		expect(validateQuickAddClient({ name: "Ada", email: "" }).isValid).toBe(
			true,
		);
	});

	it("rejects a malformed typed email", () => {
		const result = validateQuickAddClient({
			name: "Ada",
			email: "not-an-email",
		});
		expect(result.emailError).toBe("Please enter a valid email");
		expect(result.isValid).toBe(false);
	});
});

describe("QuickAddClientSheet", () => {
	it("does not create a client when the name is missing", async () => {
		const { root } = await renderSheet();
		const form = document.querySelector("form");
		expect(form).toBeTruthy();

		await act(async () => {
			form?.dispatchEvent(
				new Event("submit", { bubbles: true, cancelable: true }),
			);
		});

		expect(createClient).not.toHaveBeenCalled();
		expect(document.body.textContent).toContain("Client name is required");
		await act(async () => root.unmount());
	});

	it("creates the client through the real server function and closes", async () => {
		createClient.mockResolvedValue("client-9");
		const { root } = await renderSheet();
		const inputs = document.querySelectorAll("form input");
		// Order: name, email, company, phone.
		setInputValue(inputs[0] as HTMLInputElement, "  Ada Lovelace  ");
		setInputValue(inputs[1] as HTMLInputElement, "ada@example.com");

		const form = document.querySelector("form");
		await act(async () => {
			form?.dispatchEvent(
				new Event("submit", { bubbles: true, cancelable: true }),
			);
		});

		expect(createClient).toHaveBeenCalledTimes(1);
		expect(createClient).toHaveBeenCalledWith(
			{ fake: "supabase" },
			"user-1",
			expect.objectContaining({
				name: "Ada Lovelace",
				email: "ada@example.com",
				currency: "NGN",
				paymentTerms: "Net 14",
				status: "active",
				favorite: false,
				contact: {},
			}),
		);
		expect(onCreated).toHaveBeenCalledWith("client-9");
		expect(onOpenChange).toHaveBeenCalledWith(false);
		await act(async () => root.unmount());
	});
});
