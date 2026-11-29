import { describe, expect, it, vi } from "vitest";
import {
	runBillingRenewalReminders,
	type SendRenewalReminder,
} from "./billing-reminders";
import type { Supabase } from "./data/workspaces";

/**
 * WP-4 renewal reminders — the "no auto-renew, we email you first" half of the
 * one-time plan. The job reads the bounded due list from the DB RPC, sends one
 * email per expiring period, and marks the row only after Resend accepts it, so
 * a provider failure is retried on the next tick.
 */

const NOW = new Date("2026-11-27T09:00:00.000Z");

type DueRow = {
	owner_id: string;
	email: string | null;
	plan: string | null;
	paid_until: string | null;
};

function stubAdmin(rows: DueRow[]) {
	const updates: Array<Record<string, unknown>> = [];
	const rpc = vi.fn(async (name: string) => {
		expect(name).toBe("list_due_renewals");
		return { data: rows, error: null };
	});
	const admin = {
		rpc,
		from(table: string) {
			expect(table).toBe("account_entitlements");
			return {
				update(values: Record<string, unknown>) {
					return {
						eq(column: string, value: string) {
							updates.push({ ...values, [column]: value });
							return Promise.resolve({ data: null, error: null });
						},
					};
				},
			};
		},
	};
	return { admin: admin as unknown as Supabase, updates, rpc };
}

describe("runBillingRenewalReminders", () => {
	it("emails each due owner once and records the period it reminded for", async () => {
		const paidUntil = "2026-12-01T09:00:00.000Z";
		const { admin, updates } = stubAdmin([
			{
				owner_id: "owner-1",
				email: "owner@example.com",
				plan: "pro",
				paid_until: paidUntil,
			},
		]);
		const send = vi.fn<SendRenewalReminder>(async () => {});

		const summary = await runBillingRenewalReminders({
			admin,
			now: NOW,
			send,
		});

		expect(send).toHaveBeenCalledTimes(1);
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				to: "owner@example.com",
				ownerId: "owner-1",
				paidUntil,
				plan: "pro",
				daysLeft: 4,
			}),
		);
		expect(summary).toEqual({ scanned: 1, sent: 1, skipped: 0, failed: 0 });
		expect(updates).toHaveLength(1);
		expect(updates[0]).toMatchObject({
			owner_id: "owner-1",
			renewal_reminder_sent_for: paidUntil,
		});
	});

	it("skips a due row with no email or no paid period and does not mark it", async () => {
		const { admin, updates } = stubAdmin([
			{
				owner_id: "a",
				email: null,
				plan: "pro",
				paid_until: "2026-12-01T00:00:00.000Z",
			},
			{ owner_id: "b", email: "b@example.com", plan: "pro", paid_until: null },
		]);
		const send = vi.fn<SendRenewalReminder>(async () => {});

		const summary = await runBillingRenewalReminders({
			admin,
			now: NOW,
			send,
		});

		expect(send).not.toHaveBeenCalled();
		expect(updates).toHaveLength(0);
		expect(summary).toEqual({ scanned: 2, sent: 0, skipped: 2, failed: 0 });
	});

	it("does not mark a row when the provider rejects the email, and keeps going", async () => {
		const first = "2026-12-01T00:00:00.000Z";
		const second = "2026-12-02T00:00:00.000Z";
		const { admin, updates } = stubAdmin([
			{ owner_id: "a", email: "a@example.com", plan: "pro", paid_until: first },
			{
				owner_id: "b",
				email: "b@example.com",
				plan: "pro",
				paid_until: second,
			},
		]);
		const send = vi.fn<SendRenewalReminder>(async (args) => {
			if (args.ownerId === "a") throw new Error("provider rejected");
		});

		const summary = await runBillingRenewalReminders({
			admin,
			now: NOW,
			send,
		});

		expect(summary).toEqual({ scanned: 2, sent: 1, skipped: 0, failed: 1 });
		expect(updates).toHaveLength(1);
		expect(updates[0]).toMatchObject({
			owner_id: "b",
			renewal_reminder_sent_for: second,
		});
	});

	it("reports the whole batch as skipped when email delivery is not configured", async () => {
		const { admin, updates } = stubAdmin([
			{
				owner_id: "a",
				email: "a@example.com",
				plan: "pro",
				paid_until: "2026-12-01T00:00:00.000Z",
			},
		]);
		const previousKey = process.env.RESEND_API_KEY;
		const previousFrom = process.env.RESEND_FROM_EMAIL;
		delete process.env.RESEND_API_KEY;
		delete process.env.RESEND_FROM_EMAIL;
		try {
			const summary = await runBillingRenewalReminders({ admin, now: NOW });
			expect(summary).toEqual({ scanned: 1, sent: 0, skipped: 1, failed: 0 });
			expect(updates).toHaveLength(0);
		} finally {
			if (previousKey === undefined) delete process.env.RESEND_API_KEY;
			else process.env.RESEND_API_KEY = previousKey;
			if (previousFrom === undefined) delete process.env.RESEND_FROM_EMAIL;
			else process.env.RESEND_FROM_EMAIL = previousFrom;
		}
	});
});
