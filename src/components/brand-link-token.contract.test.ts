import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * H-4: brand link text must use the darker tokens. `text-brand` is only
 * 3.4–3.8:1 on paper and 3.3:1 on a soft tint; `text-brand-hi` clears 4.5:1 on
 * paper/paper-2 and `text-brand-on-soft` on every soft tint.
 */
const read = (relative: string) =>
	readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("brand link contrast tokens", () => {
	it("uses the darker link token in the shared Button link variant", () => {
		const button = read("./ui/button.tsx");
		expect(button).toContain('link: "text-brand-hi');
	});

	it("uses the darker hover token in the AI draft trigger", () => {
		const panel = read("../features/ai/ai-draft-panel.tsx");
		expect(panel).toContain("hover:text-brand-hi");
		expect(panel).not.toContain('hover:text-brand"');
	});

	it("uses the on-soft token for the link inside the info callout", () => {
		const board = read("./pipeline/pipeline-board.tsx");
		expect(board).toContain("text-brand-on-soft");
		// The "Quote created" link sits on paper, not a tint.
		expect(board).toContain("text-brand-hi");
	});
});
