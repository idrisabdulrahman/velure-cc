import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PanelHeader } from "./panel";

/**
 * When the header truncates, the full value must still be reachable — the
 * `title` attribute carries it for a pointer/AT user.
 */
describe("PanelHeader truncation", () => {
	const html = renderToStaticMarkup(
		<PanelHeader
			title="Monthly recurring revenue"
			sub="Billed and collected by currency for the current quarter"
		/>,
	);

	it("exposes the full title and subtitle as tooltips", () => {
		expect(html).toContain('title="Monthly recurring revenue"');
		expect(html).toContain(
			'title="Billed and collected by currency for the current quarter"',
		);
	});

	it("keeps the truncate class on both lines", () => {
		expect(html.match(/truncate/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
	});
});
