import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * WP-5 — account trial/entitlement UI contract.
 *
 * The database guard is the enforcement boundary, but the browser still has to
 * stop offering writes it knows will fail. This repo has no component-test
 * harness, so the wiring is pinned against source: the shared `useCanWrite`
 * gate on every mutation surface, the shell banner, the settings plan panel,
 * and the read-only message translation.
 */

const read = (relative: string) =>
	readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const dashboardLayout = read("./DashboardLayout.tsx");
const banner = read("./account-trial-banner.tsx");
const planPanel = read("../settings/plan-panel.tsx");
const settings = read("../../routes/settings.index.tsx");

const MUTATION_SURFACES = [
	"../../routes/invoices.index.lazy.tsx",
	"../../routes/invoices.products.tsx",
	"../../routes/invoices.products.$id.tsx",
	"../../routes/invoices.products.new.tsx",
	"../../routes/invoices.new.lazy.tsx",
	"../../routes/clients.new.lazy.tsx",
	"../clients/clients-index.tsx",
	"../expenses/expenses-index.tsx",
];

describe("account trial banner", () => {
	it("is mounted inside the dashboard content region", () => {
		expect(dashboardLayout).toContain(
			'import { AccountTrialBanner } from "#/components/dashboard/account-trial-banner";',
		);
		expect(dashboardLayout).toMatch(
			/<div ref=\{contentRef\}[^>]*>\s*<AccountTrialBanner \/>\s*<RouteTransition/,
		);
	});

	it("tells an expired owner what still works and where to upgrade", () => {
		expect(banner).toContain("Your free trial ended.");
		expect(banner).toContain("read-only");
		expect(banner).toContain(
			"Automatic reminders and recurring drafts are paused.",
		);
		expect(banner).toContain("exports");
		expect(banner).toContain("workspace switching");
		expect(banner).toContain('to="/settings"');
		expect(banner).toContain("Upgrade to keep editing");
	});

	it("shows a countdown while the trial is live", () => {
		expect(banner).toContain("Free trial");
		expect(banner).toContain("trialDaysRemaining");
		expect(banner).toContain("days left");
	});

	it("nudges the used/remaining invoice count while under the cap", () => {
		expect(banner).toContain("issuedInvoiceCount");
		expect(banner).toContain("trial invoices used");
		expect(banner).toContain("left");
		expect(banner).toContain("nearCap");
	});

	it("renders nothing for a paying or internal account", () => {
		expect(banner).toContain("return null;");
	});
});

describe("dashboard write gate", () => {
	it("replaces the role-only gate on every mutation surface", () => {
		for (const path of MUTATION_SURFACES) {
			const source = read(path);
			expect(source, `${path} must import useCanWrite`).toContain(
				'import { useCanWrite } from "#/lib/use-entitlement";',
			);
			expect(source, `${path} must derive canMutate`).toContain(
				"const canMutate = useCanWrite();",
			);
			expect(source, `${path} must not keep the role-only gate`).not.toContain(
				"canMutateWorkspace(useWorkspaceRole())",
			);
		}
	});

	it("keeps the viewer rule inside the shared gate", () => {
		const hook = read("../../lib/use-entitlement.ts");
		expect(hook).toContain("canMutateWorkspace(role) && !isReadOnly");
	});
});

describe("settings plan panel", () => {
	it("replaces the decorative Free Plan pill", () => {
		expect(settings).toContain(
			'import { PlanPanel } from "#/components/settings/plan-panel";',
		);
		expect(settings).toContain("<PlanPanel />");
		expect(settings).not.toContain("no plan is enforced yet");
	});

	it("shows real state and a one-time checkout for every status", () => {
		expect(planPanel).toContain("useEntitlement");
		expect(planPanel).toContain('"/api/billing/checkout"');
		expect(planPanel).toContain("no auto-renew");
		// The pill names the real tier; the paragraph explains read-only.
		expect(planPanel).toContain("read-only");
		expect(planPanel).toContain("Free");
		expect(planPanel).toContain("Starter");
		expect(planPanel).toContain("Pro");
		expect(planPanel).toContain("Upgrade");
		expect(planPanel).toContain("Renew");
		expect(planPanel).toContain("Card or bank transfer");
	});

	it("names the paused automations when the trial has lapsed", () => {
		expect(planPanel).toContain(
			"Automatic reminders and recurring drafts are paused too.",
		);
	});

	it("sells both tiers and both periods, and renews either plan", () => {
		// The panel is the only buyer surface: it must send the chosen pair.
		expect(planPanel).toContain("PLAN_CATALOG");
		expect(planPanel).toContain("JSON.stringify({ plan, period })");
		expect(planPanel).toContain('"starter"');
		expect(planPanel).toContain('"pro"');
		expect(planPanel).toContain("Monthly");
		expect(planPanel).toContain("Annual");
		// Honest, enforced differences only.
		expect(planPanel).toContain("PLAN_BLURB");
		const lower = planPanel.toLowerCase();
		for (const unbuilt of ["multi-currency", "ai drafting", "crm"]) {
			expect(lower).not.toContain(unbuilt);
		}
	});

	it("refreshes after returning from the Bachs checkout", () => {
		expect(planPanel).toContain('get("billing") !== "return"');
		expect(planPanel).toContain("refetch");
	});

	it("hides the settings save bar for a read-only account", () => {
		expect(settings).toContain("const { isReadOnly } = useEntitlement();");
		expect(settings).toContain("{!isViewer && !isReadOnly ? (");
	});
});

describe("collections settings read-only parity", () => {
	it("treats an expired account like a viewer for every write control", () => {
		const collections = read("../../routes/settings.collections.tsx");
		expect(collections).toContain("const readOnly = isViewer || isReadOnly;");
		expect(collections).not.toMatch(/disabled=\{isViewer\b/);
		expect(collections).toContain(
			"Your free trial ended or you have reached the 10-invoice trial limit.",
		);
	});
});
