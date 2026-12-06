// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

import { AiDraftPanel } from "./ai-draft-panel";

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(
		window.HTMLTextAreaElement.prototype,
		"value",
	)?.set;
	setter?.call(textarea, value);
	textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

async function flush() {
	for (let i = 0; i < 3; i += 1) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	}
}

afterEach(() => {
	document.body.innerHTML = "";
	vi.restoreAllMocks();
});

describe("AiDraftPanel accessibility", () => {
	it("announces the empty result as a polite status", async () => {
		globalThis.fetch = vi.fn(async () => ({
			ok: true,
			json: async () => ({
				ok: true,
				provider: "mock",
				model: "mock-model",
				generatedAt: new Date().toISOString(),
				suggestions: [],
			}),
		})) as unknown as typeof fetch;

		const container = document.createElement("div");
		document.body.append(container);
		const root = createRoot(container);
		await act(async () => {
			root.render(
				<AiDraftPanel
					currency="NGN"
					getInvoiceId={() => "inv_1"}
					ensureDraftSaved={async () => "inv_1"}
					onApply={() => undefined}
					onUndo={() => undefined}
				/>,
			);
		});

		const openToggle = [...document.querySelectorAll("button")].find((button) =>
			button.textContent?.includes("Draft with AI"),
		);
		await act(async () => openToggle?.click());

		const textarea = document.querySelector("textarea") as HTMLTextAreaElement;
		await act(async () => setTextareaValue(textarea, "two days consulting"));
		const suggest = [...document.querySelectorAll("button")].find((button) =>
			button.textContent?.includes("Suggest line items"),
		);
		await act(async () => suggest?.click());
		await flush();

		const status = document.querySelector('[role="status"]');
		expect(status?.textContent).toContain("No usable suggestions");

		await act(async () => root.unmount());
	});
});
