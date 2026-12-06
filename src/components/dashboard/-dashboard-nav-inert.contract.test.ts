import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * H-4: below `lg` the dashboard sidebar is an off-canvas drawer that is only
 * translated off-screen when closed, which leaves its links in the tab order.
 * This pins the wiring until a browser test can tab through it: the drawer must
 * be `inert` while collapsed, and only for the mobile breakpoint (the desktop
 * column is always visible, so it must never be inert).
 */

const source = readFileSync(
	fileURLToPath(new URL("./DashboardLayout.tsx", import.meta.url)),
	"utf8",
);

describe("dashboard off-canvas sidebar", () => {
	it("is inert while collapsed, but never on the desktop breakpoint", () => {
		expect(source).toContain("const isDesktopNav = useMinWidth(1024);");
		expect(source).toContain("inert={!navOpen && !isDesktopNav}");
		expect(source).not.toContain("inert={!navOpen}");
	});
});
