import { createHash } from "node:crypto";
import { Resend } from "resend";
import { TRIAL_INVOICE_CAP } from "#/lib/entitlement";
import {
	renderTrialEndingEmail,
	renderTrialLapsedEmail,
} from "./account-emails";
import type { Supabase } from "./data/workspaces";
import { logEmailDeliveryFailure } from "./email-delivery";
import { getServerEnv } from "./env";
import { getSupabaseAdminClient } from "./supabase";

/**
 * Trial lifecycle emails — the two moments a free-trial owner cannot see coming.
 *
 * The write guard and the scheduler pause are the enforcement; this job is the
 * courtesy half, so an owner is warned before the wall and told what paused
 * after it. It mirrors `billing-reminders.ts` exactly:
 *
 *   * a bounded, service-role-only RPC returns the due slice (never a customer
 *     email — the recipient is the account owner via `better_auth."user"`);
 *   * each send uses a deterministic Resend idempotency key per owner+moment;
 *   * the row is marked only AFTER Resend accepts, so a provider failure is
 *     retried on the next tick rather than silently dropped.
 *
 * Idempotency:
 *   * the warning stores the `trial_ends_at` VALUE it warned for (so a later
 *     clock would warn again) and is sent once per clock;
 *   * the lapse notice is sent once, tracked by a send timestamp.
 *
 * The invoice ceiling is deliberately NOT a third email: reaching it is a
 * visible, in-product event (the editor goes read-only and the error is
 * translated), so it is covered by the in-app near-cap nudge instead.
 */

export type TrialLifecycleSweep = {
	scanned: number;
	sent: number;
	skipped: number;
	failed: number;
};

export type TrialLifecycleSummary = {
	warnings: TrialLifecycleSweep;
	lapsed: TrialLifecycleSweep;
};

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

export type SendTrialWarning = (args: {
	to: string;
	ownerId: string;
	trialEndsAt: string;
	daysLeft: number;
	issuedInvoiceCount: number | null;
}) => Promise<void>;

export type SendTrialLapsed = (args: {
	to: string;
	ownerId: string;
	trialEndsAt: string;
}) => Promise<void>;

const WARNING_DAYS = 3;
const WARNING_BATCH = 5;
const LAPSED_BATCH = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

function daysUntil(trialEndsAt: string, now: Date): number {
	const ms = Date.parse(trialEndsAt) - now.getTime();
	return Math.max(1, Math.ceil(ms / DAY_MS));
}

function daysPhrase(days: number): string {
	return days === 1 ? "tomorrow" : `in ${days} days`;
}

function warningKey(ownerId: string, trialEndsAt: string): string {
	return `trial-warning-${createHash("sha256")
		.update(`${ownerId}:${trialEndsAt}`)
		.digest("hex")}`;
}

function lapsedKey(ownerId: string, trialEndsAt: string): string {
	return `trial-lapsed-${createHash("sha256")
		.update(`${ownerId}:${trialEndsAt}`)
		.digest("hex")}`;
}

function formatDate(value: string | null): string | undefined {
	if (!value) return undefined;
	const ms = Date.parse(value);
	if (!Number.isFinite(ms)) return undefined;
	return new Intl.DateTimeFormat("en-NG", {
		day: "numeric",
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	}).format(new Date(ms));
}

/** True when a send is possible: an injected sender, or a configured Resend. */
function emailConfigured(injected: unknown): boolean {
	return Boolean(
		injected ||
			(getServerEnv("RESEND_API_KEY") && getServerEnv("RESEND_FROM_EMAIL")),
	);
}

async function sendWarningWithResend(args: {
	to: string;
	ownerId: string;
	trialEndsAt: string;
	daysLeft: number;
	issuedInvoiceCount: number | null;
}): Promise<void> {
	const apiKey = getServerEnv("RESEND_API_KEY");
	const from = getServerEnv("RESEND_FROM_EMAIL");
	if (!apiKey || !from) {
		throw new Error("Trial lifecycle email is not configured.");
	}
	const appUrl = getServerEnv("SITE_URL") ?? "";
	const phrase = daysPhrase(args.daysLeft);
	const message = await renderTrialEndingEmail({
		daysPhrase: phrase,
		trialEndsOn: formatDate(args.trialEndsAt) ?? null,
		usedInvoices: args.issuedInvoiceCount,
		cap: TRIAL_INVOICE_CAP,
		url: `${appUrl}/settings`,
	});
	const result = await new Resend(apiKey).emails.send(
		{
			from,
			to: args.to,
			subject: `Your free trial ends ${phrase}`,
			text: message.text,
			html: message.html,
			tags: [{ name: "source", value: "trial-warning" }],
		},
		{ idempotencyKey: warningKey(args.ownerId, args.trialEndsAt) },
	);
	if (result.error) throw result.error;
}

async function sendLapsedWithResend(args: {
	to: string;
	ownerId: string;
	trialEndsAt: string;
}): Promise<void> {
	const apiKey = getServerEnv("RESEND_API_KEY");
	const from = getServerEnv("RESEND_FROM_EMAIL");
	if (!apiKey || !from) {
		throw new Error("Trial lifecycle email is not configured.");
	}
	const appUrl = getServerEnv("SITE_URL") ?? "";
	const message = await renderTrialLapsedEmail({
		trialEndedOn: formatDate(args.trialEndsAt) ?? null,
		url: `${appUrl}/settings`,
	});
	const result = await new Resend(apiKey).emails.send(
		{
			from,
			to: args.to,
			subject: "Your Invoicly free trial has ended",
			text: message.text,
			html: message.html,
			tags: [{ name: "source", value: "trial-lapsed" }],
		},
		{ idempotencyKey: lapsedKey(args.ownerId, args.trialEndsAt) },
	);
	if (result.error) throw result.error;
}

async function markSent(
	admin: Supabase,
	ownerId: string,
	patch: Record<string, string>,
	now: Date,
): Promise<void> {
	const { error } = await admin
		.from("account_entitlements")
		.update({ ...patch, updated_at: now.toISOString() })
		.eq("owner_id", ownerId);
	if (error) throw error;
}

async function runWarningSweep(
	admin: Supabase,
	now: Date,
	send?: SendTrialWarning,
): Promise<TrialLifecycleSweep> {
	const { data, error } = await admin.rpc("list_due_trial_warnings", {
		p_days: WARNING_DAYS,
		p_limit: WARNING_BATCH,
	});
	if (error) throw error;

	const rows = (data ?? []) as DueWarning[];
	const configured = emailConfigured(send);
	let sent = 0;
	let skipped = 0;
	let failed = 0;

	for (const row of rows) {
		if (!configured || !row.email || !row.trial_ends_at) {
			skipped += 1;
			continue;
		}
		try {
			await (send ?? sendWarningWithResend)({
				to: row.email,
				ownerId: row.owner_id,
				trialEndsAt: row.trial_ends_at,
				daysLeft: daysUntil(row.trial_ends_at, now),
				issuedInvoiceCount: row.issued_invoice_count,
			});
			await markSent(
				admin,
				row.owner_id,
				{ trial_reminder_sent_for: row.trial_ends_at },
				now,
			);
			sent += 1;
		} catch (error) {
			failed += 1;
			logEmailDeliveryFailure("trial-warning", error);
		}
	}

	return { scanned: rows.length, sent, skipped, failed };
}

async function runLapsedSweep(
	admin: Supabase,
	now: Date,
	send?: SendTrialLapsed,
): Promise<TrialLifecycleSweep> {
	const { data, error } = await admin.rpc("list_due_trial_lapsed", {
		p_limit: LAPSED_BATCH,
	});
	if (error) throw error;

	const rows = (data ?? []) as DueLapsed[];
	const configured = emailConfigured(send);
	let sent = 0;
	let skipped = 0;
	let failed = 0;

	for (const row of rows) {
		if (!configured || !row.email || !row.trial_ends_at) {
			skipped += 1;
			continue;
		}
		try {
			await (send ?? sendLapsedWithResend)({
				to: row.email,
				ownerId: row.owner_id,
				trialEndsAt: row.trial_ends_at,
			});
			await markSent(
				admin,
				row.owner_id,
				{ trial_lapsed_notice_sent_at: now.toISOString() },
				now,
			);
			sent += 1;
		} catch (error) {
			failed += 1;
			logEmailDeliveryFailure("trial-lapsed", error);
		}
	}

	return { scanned: rows.length, sent, skipped, failed };
}

/**
 * One scheduled pass: warn live trials inside the window, then announce lapsed
 * trials. Counts land in `job_runs.result_json`; individual email failures are
 * logged and retried next tick.
 */
export async function runTrialLifecycleEmails(
	options: Readonly<{
		admin?: Supabase;
		now?: Date;
		sendWarning?: SendTrialWarning;
		sendLapsed?: SendTrialLapsed;
	}> = {},
): Promise<TrialLifecycleSummary> {
	const admin =
		options.admin ?? (getSupabaseAdminClient() as unknown as Supabase);
	const now = options.now ?? new Date();
	return {
		warnings: await runWarningSweep(admin, now, options.sendWarning),
		lapsed: await runLapsedSweep(admin, now, options.sendLapsed),
	};
}
