// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
	}: {
		children: React.ReactNode;
		[key: string]: unknown;
	}) => <a href="/">{children}</a>,
}));

vi.mock("#/lib/auth-hook", () => ({
	useUnifiedAuth: () => ({ data: { user: { id: "user-1" } } }),
}));
vi.mock("#/lib/supabase-session", () => ({
	useSupabaseSession: () => ({ client: { fake: "supabase" } }),
}));
vi.mock("#/lib/use-entitlement", () => ({ useCanWrite: () => true }));
vi.mock("#/lib/use-workspace-capabilities", () => ({
	useWorkspaceCapabilities: () => ({
		capabilities: ["crm"],
		planId: "pro",
		isPending: false,
		isError: false,
		hasCapability: (capability: string) => capability === "crm",
	}),
}));
vi.mock("#/lib/pipeline-api", () => ({
	fetchPipelineBoard: vi.fn(),
	createOpportunity: vi.fn(),
	updateOpportunity: vi.fn(),
	moveOpportunityStage: vi.fn(),
	archiveOpportunity: vi.fn(),
	convertOpportunityToProforma: vi.fn(),
}));
vi.mock("#/server/data/clients", () => ({ listClients: vi.fn() }));
vi.mock("#/components/ui/use-toast", () => ({ toast: vi.fn() }));

import { fetchPipelineBoard } from "#/lib/pipeline-api";
import { listClients } from "#/server/data/clients";
import { PipelineBoard } from "./pipeline-board";

const boardMock = vi.mocked(fetchPipelineBoard);
const clientsMock = vi.mocked(listClients);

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

async function flush() {
	for (let i = 0; i < 4; i += 1) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

async function renderBoard() {
	boardMock.mockResolvedValue({
		stages: [{ id: "stage-1", name: "Lead", sortOrder: 0, kind: "open" }],
		opportunities: [],
	} as never);
	clientsMock.mockResolvedValue([
		{ id: "client-1", name: "Acme Ltd", status: "active" },
	] as never);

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
				<PipelineBoard />
			</QueryClientProvider>,
		);
	});
	await flush();
	return { container, root };
}

afterEach(() => {
	document.body.innerHTML = "";
	vi.clearAllMocks();
});

describe("PipelineBoard opportunity form accessibility", () => {
	it("associates every sheet label with its control", async () => {
		const { root } = await renderBoard();

		const trigger = [...document.querySelectorAll("button")].find((button) =>
			button.textContent?.includes("New opportunity"),
		) as HTMLButtonElement | undefined;
		expect(trigger).toBeTruthy();
		expect(trigger?.disabled).toBe(false);

		await act(async () => trigger?.click());
		await flush();

		const labels = [...document.querySelectorAll("label[for]")];
		expect(labels.length).toBeGreaterThanOrEqual(5);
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

	it("marks the title and client controls as required", async () => {
		const { root } = await renderBoard();

		const trigger = [...document.querySelectorAll("button")].find((button) =>
			button.textContent?.includes("New opportunity"),
		) as HTMLButtonElement | undefined;
		await act(async () => trigger?.click());
		await flush();

		const title = [...document.querySelectorAll("label[for]")].find((label) =>
			label.textContent?.includes("Title"),
		);
		const client = [...document.querySelectorAll("label[for]")].find((label) =>
			label.textContent?.includes("Client"),
		);
		const titleControl = document.getElementById(
			title?.getAttribute("for") as string,
		);
		const clientControl = document.getElementById(
			client?.getAttribute("for") as string,
		);
		expect(titleControl?.getAttribute("aria-required")).toBe("true");
		expect(clientControl?.getAttribute("aria-required")).toBe("true");

		await act(async () => root.unmount());
	});
});
