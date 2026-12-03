import { describe, expect, it, vi } from "vitest";
import type { Supabase } from "./data/workspaces";
import {
	runTrialLifecycleEmails,
	type SendTrialLapsed,
	type SendTrialWarning,
} from "./trial-lifecycle-emails";

/**
 * Trial lifecycle emails — the courtesy half of the free-trial boundary.
 *
 * The database guard and the scheduler pause are the enforcement; this job only
 * warns a live trial before it ends and announces the lapse after. These tests
 * pin the invariants a reviewer cares about: one email per moment, each row
 * marked only after the provider accepts, and every narrow slice bounded.
 */

const NOW = new Date("2026-12-01T09:00:00.000Z");

type DueWarning = {
	owner_id: string;
	email: string | null;
	trial_ends_at: string | null;
	issued_invoice_count: number | null;
};

type DueLapsed = {
	owner_id: string;
	email: string | null;
	trial_ends_at: string | null;
};

function stubAdmin(overrides: {
	warnings?: DueWarning[];
	lapsed?: DueLapsed[];
}) {
	const updates: Array<Record<string, unknown>> = [];
	const rpc = vi.fn(async (name: string) => {
		if (name === "list_due_trial_warnings")
			return { data: overrides.warnings ?? [], error: null };
		if (name === "list_due_trial_lapsed")
			return { data: overrides.lapsed ?? [], error: null };
		throw new Error(`unexpected rpc: ${name}`);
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

describe("runTrialLifecycleEmails", () => {
	it("warns a due trial once and announces the lapse, marking each moment", async () => {
		const trialEndsAt = "2026-12-04T09:00:00.000Z";
		const lapsedEndsAt = "2026-11-30T09:00:00.000Z";
		const { admin, updates, rpc } = stubAdmin({
			warnings: [
				{
					owner_id: "owner-1",
					email: "owner@example.com",
					trial_ends_at: trialEndsAt,
					issued_invoice_count: 4,
				},
			],
			lapsed: [
				{
					owner_id: "owner-2",
					email: "lapsed@example.com",
					trial_ends_at: lapsedEndsAt,
				},
			],
		});
		const sendWarning = vi.fn<SendTrialWarning>(async () => {});
		const sendLapsed = vi.fn<SendTrialLapsed>(async () => {});

		const summary = await runTrialLifecycleEmails({
			admin,
			now: NOW,
			sendWarning,
			sendLapsed,
		});

		expect(sendWarning).toHaveBeenCalledWith({
			to: "owner@example.com",
			ownerId: "owner-1",
			trialEndsAt,
			daysLeft: 3,
			issuedInvoiceCount: 4,
		});
		expect(sendLapsed).toHaveBeenCalledWith({
			to: "lapsed@example.com",
			ownerId: "owner-2",
			trialEndsAt: lapsedEndsAt,
		});
		expect(summary).toEqual({
			warnings: { scanned: 1, sent: 1, skipped: 0, failed: 0 },
			lapsed: { scanned: 1, sent: 1, skipped: 0, failed: 0 },
		});
		// The warning stores the clock VALUE; the lapse stores a timestamp.
		expect(updates).toHaveLength(2);
		expect(updates[0]).toMatchObject({
			owner_id: "owner-1",
			trial_reminder_sent_for: trialEndsAt,
		});
		expect(updates[1]).toMatchObject({ owner_id: "owner-2" });
		expect(updates[1].trial_lapsed_notice_sent_at).toBe(NOW.toISOString());
		// Both slices stay bounded for the Workers subrequest budget.
		expect(rpc).toHaveBeenCalledWith("list_due_trial_warnings", {
			p_days: 3,
			p_limit: 5,
		});
		expect(rpc).toHaveBeenCalledWith("list_due_trial_lapsed", { p_limit: 5 });
	});

	it("rounds days left up and never warns with zero days", async () => {
		const { admin } = stubAdmin({
			warnings: [
				{
					owner_id: "a",
					email: "a@example.com",
					trial_ends_at: "2026-12-01T21:00:00.000Z", // 12h out
					issued_invoice_count: 0,
				},
			],
		});
		const sendWarning = vi.fn<SendTrialWarning>(async () => {});

		await runTrialLifecycleEmails({
			admin,
			now: NOW,
			sendWarning,
			sendLapsed: vi.fn<SendTrialLapsed>(async () => {}),
		});

		expect(sendWarning).toHaveBeenCalledWith(
			expect.objectContaining({ ownerId: "a", daysLeft: 1 }),
		);
	});

	it("skips a row with no recipient or no clock and does not mark it", async () => {
		const { admin, updates } = stubAdmin({
			warnings: [
				{
					owner_id: "a",
					email: null,
					trial_ends_at: "2026-12-04T09:00:00.000Z",
					issued_invoice_count: 1,
				},
				{
					owner_id: "b",
					email: "b@example.com",
					trial_ends_at: null,
					issued_invoice_count: 1,
				},
			],
			lapsed: [
				{
					owner_id: "c",
					email: null,
					trial_ends_at: "2026-11-30T00:00:00.000Z",
				},
			],
		});
		const sendWarning = vi.fn<SendTrialWarning>(async () => {});
		const sendLapsed = vi.fn<SendTrialLapsed>(async () => {});

		const summary = await runTrialLifecycleEmails({
			admin,
			now: NOW,
			sendWarning,
			sendLapsed,
		});

		expect(sendWarning).not.toHaveBeenCalled();
		expect(sendLapsed).not.toHaveBeenCalled();
		expect(updates).toHaveLength(0);
		expect(summary).toEqual({
			warnings: { scanned: 2, sent: 0, skipped: 2, failed: 0 },
			lapsed: { scanned: 1, sent: 0, skipped: 1, failed: 0 },
		});
	});

	it("does not mark a row when the provider rejects the email, and keeps going", async () => {
		const first = "2026-12-03T09:00:00.000Z";
		const second = "2026-12-04T09:00:00.000Z";
		const { admin, updates } = stubAdmin({
			warnings: [
				{
					owner_id: "a",
					email: "a@example.com",
					trial_ends_at: first,
					issued_invoice_count: 0,
				},
				{
					owner_id: "b",
					email: "b@example.com",
					trial_ends_at: second,
					issued_invoice_count: 0,
				},
			],
		});
		const sendWarning = vi.fn<SendTrialWarning>(async (args) => {
			if (args.ownerId === "a") throw new Error("provider rejected");
		});

		const summary = await runTrialLifecycleEmails({
			admin,
			now: NOW,
			sendWarning,
			sendLapsed: vi.fn<SendTrialLapsed>(async () => {}),
		});

		expect(summary.warnings).toEqual({
			scanned: 2,
			sent: 1,
			skipped: 0,
			failed: 1,
		});
		expect(updates).toHaveLength(1);
		expect(updates[0]).toMatchObject({
			owner_id: "b",
			trial_reminder_sent_for: second,
		});
	});

	it("reports both batches as skipped when email delivery is not configured", async () => {
		const { admin, updates } = stubAdmin({
			warnings: [
				{
					owner_id: "a",
					email: "a@example.com",
					trial_ends_at: "2026-12-04T09:00:00.000Z",
					issued_invoice_count: 0,
				},
			],
			lapsed: [
				{
					owner_id: "b",
					email: "b@example.com",
					trial_ends_at: "2026-11-30T09:00:00.000Z",
				},
			],
		});
		const previousKey = process.env.RESEND_API_KEY;
		const previousFrom = process.env.RESEND_FROM_EMAIL;
		delete process.env.RESEND_API_KEY;
		delete process.env.RESEND_FROM_EMAIL;
		try {
			const summary = await runTrialLifecycleEmails({ admin, now: NOW });
			expect(summary).toEqual({
				warnings: { scanned: 1, sent: 0, skipped: 1, failed: 0 },
				lapsed: { scanned: 1, sent: 0, skipped: 1, failed: 0 },
			});
			expect(updates).toHaveLength(0);
		} finally {
			if (previousKey === undefined) delete process.env.RESEND_API_KEY;
			else process.env.RESEND_API_KEY = previousKey;
			if (previousFrom === undefined) delete process.env.RESEND_FROM_EMAIL;
			else process.env.RESEND_FROM_EMAIL = previousFrom;
		}
	});
});
