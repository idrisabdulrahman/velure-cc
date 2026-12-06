import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EInvoicingOnly } from "./live-safe";

/**
 * The single gate the mock/NRS surfaces render through. Default off means the
 * children (mock-sandbox UI, disclaimers, badges) never reach the DOM.
 */

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("EInvoicingOnly", () => {
	it("renders nothing while the flag is off (default)", () => {
		const markup = renderToStaticMarkup(
			<EInvoicingOnly>
				<p>MOCK SANDBOX — NOT NRS CLEARED</p>
			</EInvoicingOnly>,
		);
		expect(markup).toBe("");
		expect(markup).not.toContain("MOCK");
	});

	it("renders its children once the flag is on", () => {
		vi.stubEnv("VITE_EINVOICING_ENABLED", "true");
		const markup = renderToStaticMarkup(
			<EInvoicingOnly>
				<p>MOCK SANDBOX — NOT NRS CLEARED</p>
			</EInvoicingOnly>,
		);
		expect(markup).toContain("MOCK SANDBOX — NOT NRS CLEARED");
	});
});
