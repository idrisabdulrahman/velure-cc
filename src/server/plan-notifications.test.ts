import { afterEach, describe, expect, it, vi } from "vitest";
import { notifyPlanActivated } from "./plan-notifications";

const { send, query } = vi.hoisted(() => ({
	send: vi.fn(),
	query: vi.fn(),
}));

vi.mock("resend", () => ({
	Resend: class {
		emails = { send };
	},
}));

vi.mock("./env", () => ({
	getServerEnv: (name: string) =>
		({
			RESEND_API_KEY: "key",
			RESEND_FROM_EMAIL: "Invoicly <billing@example.com>",
			SITE_URL: "https://invoicly.cv",
		})[name],
}));

vi.mock("./member-directory", () => ({
	getMemberDirectoryPool: () => ({ query }),
}));

afterEach(() => {
	send.mockReset().mockResolvedValue({ data: { id: "email-1" }, error: null });
	query.mockReset();
});

const basis = {
	ownerId: "owner-1",
	checkoutId: "chk_planA",
	plan: "pro",
	period: "annual",
	amount: 134_400,
	paidUntil: "2027-12-01T11:22:55.360Z",
};

describe("plan activation notification", () => {
	it("emails the account owner that Pro is active", async () => {
		query.mockResolvedValue({ rows: [{ email: "owner@example.com" }] });

		await notifyPlanActivated(basis);

		expect(query).toHaveBeenCalledWith(
			expect.stringContaining('better_auth."user"'),
			["owner-1"],
		);
		expect(send).toHaveBeenCalledTimes(1);
		const [message, options] = send.mock.calls[0];
		expect(message).toMatchObject({
			to: "owner@example.com",
			subject: "Invoicly Pro is active",
			tags: [{ name: "source", value: "plan-activated" }],
		});
		expect(message.text).toContain("₦134,400.00");
		expect(message.text).toContain("1 December 2027");
		expect(message.text).toContain("does not auto-renew");
		expect(message.text).toContain("https://invoicly.cv/settings");
		expect(options.idempotencyKey).toMatch(/^[0-9a-f]{64}$/);
	});

	it("names Starter when a Starter purchase is confirmed", async () => {
		query.mockResolvedValue({ rows: [{ email: "owner@example.com" }] });

		await notifyPlanActivated({
			...basis,
			plan: "starter",
			period: "monthly",
			amount: 6_000,
		});

		const [message] = send.mock.calls[0];
		expect(message.subject).toBe("Invoicly Starter is active");
		expect(message.text).toContain("₦6,000.00");
		expect(message.text).toContain("Billing period: Monthly");
	});

	it("keys the send per checkout so a redelivery cannot double-send", async () => {
		query.mockResolvedValue({ rows: [{ email: "owner@example.com" }] });

		await notifyPlanActivated(basis);
		await notifyPlanActivated(basis);
		await notifyPlanActivated({ ...basis, checkoutId: "chk_planB" });

		const keys = send.mock.calls.map(([, options]) => options.idempotencyKey);
		expect(keys[0]).toBe(keys[1]);
		expect(keys[0]).not.toBe(keys[2]);
	});

	it("sends nothing when the owner has no identity row", async () => {
		query.mockResolvedValue({ rows: [] });

		await notifyPlanActivated(basis);

		expect(send).not.toHaveBeenCalled();
	});

	it("swallows a delivery failure so it can never fail fulfilment", async () => {
		query.mockResolvedValue({ rows: [{ email: "owner@example.com" }] });
		send.mockResolvedValue({ data: null, error: { name: "validation_error" } });
		const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

		await expect(notifyPlanActivated(basis)).resolves.toBeUndefined();
		expect(errorLog).toHaveBeenCalled();
		errorLog.mockRestore();
	});
});
