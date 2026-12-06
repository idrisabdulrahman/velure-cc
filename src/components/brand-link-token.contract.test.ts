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

	it("uses the on-soft token for dropdown/select keyboard focus rows", () => {
		for (const file of ["./ui/dropdown-menu.tsx", "./ui/select.tsx"]) {
			const source = read(file);
			expect(source, file).toContain(
				"focus:bg-brand-soft focus:text-brand-on-soft",
			);
			// No focus row may keep the sub-4.5:1 `text-brand` on the soft tint.
			expect(source, file).not.toContain("focus:text-brand ");
		}
	});

	it("uses the on-soft token on the remaining brand-on-soft surfaces", () => {
		expect(read("./dashboard/plan-badge.tsx")).toContain("bg-brand-soft");
		expect(read("./dashboard/plan-badge.tsx")).toContain("text-brand-on-soft");
		expect(read("./redesign/list-row.tsx")).toContain(
			'accent: "bg-brand-soft text-brand-on-soft"',
		);
	});

	it("paints the accent pill and active sidebar item with the on-soft token", () => {
		const css = readFileSync(
			fileURLToPath(new URL("../styles.css", import.meta.url)),
			"utf8",
		);
		const ruleFor = (selector: string) =>
			css.match(new RegExp(`\\.${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
		// `.hm-pill--accent` and `.hm-side-item--active` sit on --hm-accent-soft
		// (4.25:1 with --hm-accent-hi); the on-soft token clears 5.4:1.
		expect(ruleFor("hm-pill--accent")).toContain(
			"color: var(--hm-accent-on-soft);",
		);
		expect(ruleFor("hm-side-item--active")).toContain(
			"color: var(--hm-accent-on-soft);",
		);
	});
});
