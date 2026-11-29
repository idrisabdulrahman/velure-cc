import { createHash } from "node:crypto";
import { Resend } from "resend";
import type { Supabase } from "./data/workspaces";
import { logEmailDeliveryFailure } from "./email-delivery";
import { getServerEnv } from "./env";
import { getSupabaseAdminClient } from "./supabase";

/**
 * Renewal reminders for the one-time paid plan.
 *
 * There is no auto-renew: a purchase buys a fixed period and the scheduler
 * emails the owner before `paid_until` so they can decide. Fulfilment is a
 * one-time NGN Bachs checkout (WP-4); this job is the other half of that
 * promise ("no auto-renew — we email you before it lapses").
 *
 * Idempotency:
 *   * `public.list_due_renewals` returns only active rows inside the reminder
 *     window whose `renewal_reminder_sent_for` is null or older than the
 *     current `paid_until`, and caps the batch for the Workers subrequest
 *     budget;
 *   * each email uses a deterministic Resend idempotency key per owner+period;
 *   * the row is marked only AFTER the email is accepted, so a provider
 *     failure is retried on the next tick rather than silently dropped.
 */

export type RenewalReminderSummary = {
	scanned: number;
	sent: number;
	skipped: number;
	failed: number;
};

type DueRenewal = {
	owner_id: string;
	email: string | null;
	plan: string | null;
	paid_until: string | null;
};

export type SendRenewalReminder = (args: {
	to: string;
	ownerId: string;
	paidUntil: string;
	plan: string | null;
	daysLeft: number;
}) => Promise<void>;

const REMINDER_DAYS = 7;
const REMINDER_BATCH = 10;

function daysUntil(paidUntil: string, now: Date): number {
	const ms = Date.parse(paidUntil) - now.getTime();
	return Math.max(1, Math.ceil(ms / (24 * 60 * 60 * 1000)));
}

function reminderIdempotencyKey(ownerId: string, paidUntil: string): string {
	return `renewal-${createHash("sha256")
		.update(`${ownerId}:${paidUntil}`)
		.digest("hex")}`;
}

async function sendWithResend(args: {
	to: string;
	ownerId: string;
	paidUntil: string;
	plan: string | null;
	daysLeft: number;
}): Promise<void> {
	const apiKey = getServerEnv("RESEND_API_KEY");
	const from = getServerEnv("RESEND_FROM_EMAIL");
	if (!apiKey || !from) {
		throw new Error("Renewal reminder email is not configured.");
	}
	const appUrl = getServerEnv("SITE_URL") ?? "";
	const planName = args.plan === "pro" ? "Invoicly Pro" : "your Invoicly plan";
	const days = args.daysLeft === 1 ? "tomorrow" : `in ${args.daysLeft} days`;
	const result = await new Resend(apiKey).emails.send(
		{
			from,
			to: args.to,
			subject: `${planName} ends ${days}`,
			text: [
				`Your ${planName} access ends ${days}.`,
				"Invoicly does not auto-renew, so nothing is charged automatically.",
				`To keep editing without interruption, renew before your access lapses: ${appUrl}/settings`,
				"If you do nothing, your workspace becomes read-only but your data stays readable and exports keep working.",
			].join("\n\n"),
			html: `<div style="font-family:Arial,sans-serif;color:#111;line-height:1.5"><p>Your <strong>${planName}</strong> access ends ${days}.</p><p>Invoicly does not auto-renew, so nothing is charged automatically.</p><p><a href="${appUrl}/settings">Renew before your access lapses</a></p><p>If you do nothing, your workspace becomes read-only but your data stays readable and exports keep working.</p></div>`,
			tags: [{ name: "source", value: "billing-renewal" }],
		},
		{ idempotencyKey: reminderIdempotencyKey(args.ownerId, args.paidUntil) },
	);
	if (result.error) throw result.error;
}

/**
 * One scheduled pass. Returns counts so `job_runs.result_json` shows what
 * happened; individual email failures are logged and retried next tick.
 */
export async function runBillingRenewalReminders(
	options: Readonly<{
		admin?: Supabase;
		now?: Date;
		send?: SendRenewalReminder;
	}> = {},
): Promise<RenewalReminderSummary> {
	const admin =
		options.admin ?? (getSupabaseAdminClient() as unknown as Supabase);
	const now = options.now ?? new Date();
	const send = options.send;
	const configured = Boolean(
		send ||
			(getServerEnv("RESEND_API_KEY") && getServerEnv("RESEND_FROM_EMAIL")),
	);

	const { data, error } = await admin.rpc("list_due_renewals", {
		p_days: REMINDER_DAYS,
		p_limit: REMINDER_BATCH,
	});
	if (error) throw error;

	const rows = (data ?? []) as DueRenewal[];
	let sent = 0;
	let skipped = 0;
	let failed = 0;

	for (const row of rows) {
		if (!configured || !row.email || !row.paid_until) {
			skipped += 1;
			continue;
		}
		try {
			await (send ?? sendWithResend)({
				to: row.email,
				ownerId: row.owner_id,
				paidUntil: row.paid_until,
				plan: row.plan,
				daysLeft: daysUntil(row.paid_until, now),
			});
			const { error: markError } = await admin
				.from("account_entitlements")
				.update({
					renewal_reminder_sent_for: row.paid_until,
					updated_at: now.toISOString(),
				})
				.eq("owner_id", row.owner_id);
			if (markError) throw markError;
			sent += 1;
		} catch (error) {
			failed += 1;
			logEmailDeliveryFailure("billing-renewal", error);
		}
	}

	return { scanned: rows.length, sent, skipped, failed };
}
