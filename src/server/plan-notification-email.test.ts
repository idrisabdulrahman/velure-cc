import { describe, expect, it } from "vitest";
import {
	type PlanActivatedEmailInput,
	renderPlanActivatedEmail,
} from "./plan-notification-email";

/**
 * Pro-activation email rendering.
 *
 * Pins the presentation contract shared with the customer reminder emails: one
 * brand, the real amount and expiry, an absolute "Manage your plan" CTA, the
 * Invoicly contact block and a plain-text fallback. Pricing, fulfilment and the
 * Resend call stay in `plan-notifications.ts`, so nothing here can move money.
 */

const input: PlanActivatedEmailInput = {
	planLabel: "Invoicly Pro",
	period: "annual",
	amount: "₦134,400.00",
	activeUntil: "1 December 2027",
	manageUrl: "https://invoicly.cv/settings",
};

describe("plan activation email", () => {
	it("advertises the plan and its paid period in the subject line", async () => {
		const message = await renderPlanActivatedEmail(input);
		expect(message.subject).toBe("Invoicly Pro is active");
		expect(message.preheader).toContain("1 December 2027");
	});

	it("shows the amount paid and the expiry on the branded card", async () => {
		const { html } = await renderPlanActivatedEmail(input);
		expect(html).toContain("₦134,400.00");
		expect(html).toContain("1 December 2027");
		expect(html).toContain("Annual");
		expect(html).toContain("Amount paid");
		expect(html).toContain("Active until");
	});

	it("links the CTA to the plan page and offers a copyable fallback", async () => {
		const { html } = await renderPlanActivatedEmail(input);
		expect(html).toContain('href="https://invoicly.cv/settings"');
		expect(html).toContain("Manage your plan");
		expect(html).toContain("copy this link into your browser");
	});

	it("ships the Invoicly contact footer, not an office in Lagos", async () => {
		const { html } = await renderPlanActivatedEmail(input);
		expect(html).toContain("support@invoicly.cv");
		expect(html).toContain("Ilorin, Kwara State");
		expect(html).not.toContain("Lagos");
	});

	it("makes the no-auto-renew promise explicit", async () => {
		const { html } = await renderPlanActivatedEmail(input);
		expect(html).toContain("does not auto-renew");
		expect(html).toContain("before your access lapses");
	});

	it("renders a plain-text fallback carrying the same facts", async () => {
		const { text } = await renderPlanActivatedEmail(input);
		expect(text).toContain("Invoicly Pro is active");
		expect(text).toContain("₦134,400.00");
		expect(text).toContain("1 December 2027");
		expect(text).toContain("does not auto-renew");
		expect(text).toContain("https://invoicly.cv/settings");
		expect(text).toContain("support@invoicly.cv");
		expect(text).toContain("Ilorin, Kwara State");
	});

	it("renders the monthly period when that is what was bought", async () => {
		const { html, text } = await renderPlanActivatedEmail({
			...input,
			period: "monthly",
		});
		expect(html).toContain("Monthly");
		expect(text).toContain("Billing period: Monthly");
	});

	it("shows the Starter tier, not Pro, when Starter was bought", async () => {
		const { html, subject, text } = await renderPlanActivatedEmail({
			...input,
			planLabel: "Invoicly Starter",
			period: "monthly",
			amount: "₦6,000.00",
		});
		expect(subject).toBe("Invoicly Starter is active");
		expect(html).toContain("Invoicly Starter");
		expect(html).toContain("₦6,000.00");
		expect(html).not.toContain(">Pro<");
		expect(text).toContain("Invoicly Starter is active");
	});
});
