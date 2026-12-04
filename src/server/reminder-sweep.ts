import {
	effectiveStatus,
	hasCapability,
	isReminderSendingAllowed,
} from "#/lib/entitlement";
import { rowToEntitlement } from "./data/entitlements";
import { runReminderBatch } from "./data/reminders";
import { sendQueuedEmails } from "./data/reminders-send-queue";
import type { Supabase } from "./data/workspaces";
import { formatErrorMessage } from "./error-message";
import { getSupabaseAdminClient } from "./supabase";

/**
 * T1 — server-side reminder sweep.
 *
 * Until now reminders were only ever scanned/sent when an operator pressed
 * *Scan invoices* / *Send queue* in Settings, so nothing happened between
 * visits. This sweep runs the same data functions for active workspaces and
 * records one `reminder_runs` row per workspace (the bookkeeping table the
 * collections page reads).
 *
 * **Bounded per tick (2026-10-30).** Sweeping every workspace in one pass does
 * not fit the tick: pg_net times the tick out at 10 s, and each workspace costs
 * a few hundred milliseconds (several Supabase round trips, and the default
 * rule scans every invoice), so the first live tick died after 10 of 111
 * workspaces and starved every later job. The sweep now walks active
 * workspaces in `user_id` order from a persisted **cursor**, sweeping at most
 * `SCHEDULER_REMINDER_SWEEP_BATCH` workspaces and stopping once it has spent
 * `SCHEDULER_REMINDER_SWEEP_BUDGET_MS` of wall clock, then records the cursor it
 * reached so the next tick resumes. When it reaches the end of the list the
 * cursor resets to `null` and the next tick starts over, so every workspace is
 * swept within a bounded number of ticks. The scheduler runs this job **last**,
 * so a slow sweep can never starve the cheap jobs.
 *
 * The cursor is read from and written to the latest `reminder_sweep` row in
 * `job_runs` (`result_json.nextCursor`). That table already records one row per
 * run, so the resume point lives with the run that produced it instead of
 * needing another server-only table; a missing/denied table or a failed run
 * simply restarts from the beginning, which is safe because every downstream
 * write is idempotent.
 *
 * Sending customer email is IRREVERSIBLE, so the outbound step stays behind the
 * `SCHEDULER_REMINDER_SEND_ENABLED === "true"` switch: by default the sweep only
 * scans and queues, exactly the safe half of the manual flow. The queue is
 * drained on the next tick after the switch is turned on.
 *
 * Tenancy: workspaces come from `active_workspaces` (one row per user) and each
 * call is scoped by that `user_id`; the sweep never crosses a workspace
 * boundary because every downstream query filters by the owner's workspace.
 */

export type ReminderSweepSummary = {
	workspaceCount: number;
	scannedCount: number;
	queuedCount: number;
	sentCount: number;
	skippedCount: number;
	failedCount: number;
	/**
	 * Workspaces skipped because the owner's trial or paid period has lapsed.
	 * Their queued events stay queued and resume after an upgrade.
	 */
	pausedCount: number;
	sendEnabled: boolean;
	errors: string[];
	/**
	 * Resume point for the next tick: the last swept owner id, or `null` when
	 * the sweep reached the end of the workspace list and wrapped. Persisted by
	 * the scheduler in `job_runs.result_json`.
	 */
	nextCursor: string | null;
	/** True when the batch cap or the time budget stopped the sweep early. */
	truncated: boolean;
};

export type ReminderSweepOptions = Readonly<{
	admin?: Supabase;
	now?: Date;
	/** Override the env switch (tests). */
	send?: boolean;
	/**
	 * Resume after this owner id. Omit to read the persisted cursor; pass
	 * `null` to force a restart from the beginning (tests).
	 */
	cursor?: string | null;
	/** Max workspaces this tick. Defaults to the env var or 50. */
	batchSize?: number;
	/** Wall-clock budget in ms. Defaults to the env var or 7000. */
	budgetMs?: number;
	/**
	 * Max reminder EMAILS sent across the whole tick. Each send costs ~3
	 * subrequests and the tick shares the Workers 50-subrequest ceiling with
	 * every scan query, so an unbounded drain on one workspace with a large
	 * queue kills the tick mid-send (observed live 2026-11-22). Capped sends
	 * stay `queued` and drain over following ticks. Defaults to the
	 * `SCHEDULER_REMINDER_SEND_BUDGET` env var or 3.
	 */
	sendBudget?: number;
}>;

const SEND_SWITCH = "SCHEDULER_REMINDER_SEND_ENABLED";
const BATCH_SWITCH = "SCHEDULER_REMINDER_SWEEP_BATCH";
const BUDGET_SWITCH = "SCHEDULER_REMINDER_SWEEP_BUDGET_MS";
const SWEEP_JOB_NAME = "reminder_sweep";

/**
 * EML-07: Nigeria is UTC+1 year-round (WAT, no DST), but the cron fires every
 * 10 minutes in UTC and used to send reminders around the clock — a live sample
 * showed 14 of the last 17 delivered reminders landing 00:00–06:00 UTC
 * (01:00–04:00 WAT). Automatic sending now waits for Nigerian business hours,
 * and the scan calendar day is read in WAT too so a reminder due "today" is not
 * queued a day early between 23:00 and midnight UTC (REL-05).
 */
const REMINDER_WAT_OFFSET_MS = 60 * 60 * 1000;
/** 08:00 WAT, inclusive. */
const REMINDER_SEND_WINDOW_START_HOUR = 8;
/** 18:00 WAT, exclusive. */
const REMINDER_SEND_WINDOW_END_HOUR = 18;
const IGNORE_SEND_WINDOW_SWITCH = "SCHEDULER_REMINDER_IGNORE_SEND_WINDOW";

/** The WAT (UTC+1) calendar date `YYYY-MM-DD` for an instant. */
export function watDateOnly(now: Date): string {
	return new Date(now.getTime() + REMINDER_WAT_OFFSET_MS)
		.toISOString()
		.slice(0, 10);
}

/**
 * Whether automatic reminder email may leave right now: 08:00–18:00 WAT, any
 * day. Events that come due overnight stay `queued` and drain on the first
 * in-window tick; the scan still runs so the queue is ready. Setting
 * `SCHEDULER_REMINDER_IGNORE_SEND_WINDOW=true` restores 24/7 sending.
 *
 * Weekends are deliberately not excluded: the defect was night-time delivery,
 * and a blanket weekend gap would strand reminders queued on Saturday evening
 * until Monday.
 */
export function isWithinReminderSendWindow(now: Date): boolean {
	if (process.env[IGNORE_SEND_WINDOW_SWITCH] === "true") return true;
	const wat = new Date(now.getTime() + REMINDER_WAT_OFFSET_MS);
	const hour = wat.getUTCHours();
	return (
		hour >= REMINDER_SEND_WINDOW_START_HOUR &&
		hour < REMINDER_SEND_WINDOW_END_HOUR
	);
}

/**
 * The ONE read of the automatic-sending switch, so the settings UI and the
 * sweep can never disagree. Returns a plain boolean; the raw env value never
 * leaves the server.
 */
export function isAutomaticReminderSendingEnabled(): boolean {
	return process.env[SEND_SWITCH] === "true";
}
/**
 * The tick faces TWO ceilings in production, both imposed on the Cloudflare
 * Pages Function behind `/api/cron/tick`:
 *
 *   * **50 external subrequests per invocation** (free plan; paid is 10,000 —
 *     documented by Cloudflare), and
 *   * **10 s** — the `pg_net` timeout set by the cron migration.
 *
 * A live tick that swept ~11 workspaces made **49** requests (≈4 per workspace:
 * `active_workspaces`, `reminder_rules`, `invoices`, `reminder_runs`) and ran
 * ~8.5 s. The sweep's own `job_runs` row — the only writer of the resume cursor
 * — was therefore the 50th request and was **dropped**: `nextCursor` never
 * persisted, the sweep restarted from the front every tick, and ~100 of 111
 * workspaces were never swept. These caps keep the whole tick under BOTH
 * ceilings with headroom for the four cheaper jobs and their bookkeeping:
 *
 *   8 workspaces × 4 + ~10 fixed ≈ 42 subrequests, and
 *   5 s sweep budget + ~2 s other jobs ≈ 7 s wall clock.
 *
 * The per-workspace cost is an ESTIMATE: a workspace with many due invoices adds
 * one `queueReminderEvent` request per queued invoice, and the time budget — not
 * the batch cap — is what stops a pathological workspace from eating the tick.
 *
 * With automatic SENDING on, the sweep phase costs ~8 subrequests/workspace
 * (scan ~4, send phase ~4 even with an empty queue — the drain returns before
 * the quota read when nothing is queued), so the send-enabled tick walks
 * REMINDER_SWEEP_DEFAULT_SEND_BATCH_SIZE (3) workspaces: 4 jobs × ~4 fixed +
 * 3 × 8 ≈ 40, with headroom for per-due-invoice queueing inserts. Sends draw
 * from an explicit per-tick budget (`REMINDER_SWEEP_DEFAULT_SEND_BUDGET`,
 * env `SCHEDULER_REMINDER_SEND_BUDGET`); capped events stay `queued` for the
 * next tick. 8 workspaces × ~8 + ~15 fixed is the send-ON worst case the
 * first live tick hit and exceeded — hence the smaller send batch.
 */
export const REMINDER_SWEEP_DEFAULT_BUDGET_MS = 5000;
export const REMINDER_SWEEP_DEFAULT_BATCH_SIZE = 8;
/** Batch when sending is ON: the send phase adds ~4 subrequests/workspace. */
export const REMINDER_SWEEP_DEFAULT_SEND_BATCH_SIZE = 3;
export const REMINDER_SWEEP_DEFAULT_SEND_BUDGET = 3;
const SEND_BUDGET_SWITCH = "SCHEDULER_REMINDER_SEND_BUDGET";

function positiveInt(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * The cursor the previous tick recorded, read from the latest `reminder_sweep`
 * `job_runs` row. Best-effort: a missing table, an unreadable row, or a failed
 * previous run all return `null`, which restarts the sweep from the front.
 */
async function readPreviousCursor(admin: Supabase): Promise<string | null> {
	try {
		const { data, error } = await admin
			.from("job_runs")
			.select("result_json")
			.eq("job_name", SWEEP_JOB_NAME)
			.order("started_at", { ascending: false })
			.limit(1)
			.maybeSingle();
		if (error) return null;
		const result = (data as { result_json?: unknown } | null)?.result_json;
		const cursor = (result as { nextCursor?: unknown } | null)?.nextCursor;
		return typeof cursor === "string" && cursor.length > 0 ? cursor : null;
	} catch {
		return null;
	}
}

export async function runReminderSweep(
	options: ReminderSweepOptions = {},
): Promise<ReminderSweepSummary> {
	const admin =
		options.admin ?? (getSupabaseAdminClient() as unknown as Supabase);
	const now = options.now ?? new Date();
	// The business calendar is Nigerian, so "today" is the WAT day, not the UTC
	// day (REL-05): otherwise a reminder is queued a day early between 23:00 and
	// midnight UTC and the run is filed under the wrong date.
	const today = watDateOnly(now);
	const timestamp = now.toISOString();
	const sendEnabled = options.send ?? isAutomaticReminderSendingEnabled();
	// Sends wait for Nigerian business hours; scans run around the clock so the
	// queue is ready when the window opens (EML-07).
	const sendWindowOpen = sendEnabled && isWithinReminderSendWindow(now);
	const batchSize =
		options.batchSize ??
		positiveInt(
			process.env[BATCH_SWITCH],
			// Sending adds ~4 subrequests per workspace (active-workspace resolve,
			// queued-event listing, quota read, drain), so a send-enabled tick
			// walks fewer workspaces per tick. First live send tick (2026-11-22):
			// 6 workspaces × ~8 + ~15 fixed jobs blew the 50-request ceiling in
			// the last workspace's send phase.
			sendEnabled
				? REMINDER_SWEEP_DEFAULT_SEND_BATCH_SIZE
				: REMINDER_SWEEP_DEFAULT_BATCH_SIZE,
		);
	const budgetMs =
		options.budgetMs ??
		positiveInt(process.env[BUDGET_SWITCH], REMINDER_SWEEP_DEFAULT_BUDGET_MS);
	const sendBudget =
		options.sendBudget ??
		positiveInt(
			process.env[SEND_BUDGET_SWITCH],
			REMINDER_SWEEP_DEFAULT_SEND_BUDGET,
		);
	const cursor =
		options.cursor === undefined
			? await readPreviousCursor(admin)
			: options.cursor;

	const summary: ReminderSweepSummary = {
		workspaceCount: 0,
		scannedCount: 0,
		queuedCount: 0,
		sentCount: 0,
		skippedCount: 0,
		failedCount: 0,
		pausedCount: 0,
		sendEnabled,
		errors: [],
		nextCursor: cursor,
		truncated: false,
	};

	// Bounded single page in a stable order. The cursor filter makes this the
	// next window of workspaces rather than an ever-growing offset scan, so the
	// read can never be silently capped by PostgREST's `max-rows`.
	let query = admin
		.from("active_workspaces")
		.select("user_id")
		.order("user_id", { ascending: true })
		.limit(batchSize);
	if (cursor) query = query.gt("user_id", cursor);
	const { data, error } = await query;
	if (error) throw error;
	const rows = (data ?? []) as Array<{ user_id: string }>;

	// Pause the sweep for an owner whose trial or paid period has lapsed. This
	// is ONE batched read per tick rather than one read per workspace, so the
	// 50-subrequest ceiling is unaffected by the batch size. Owners with no
	// entitlement row are simply absent from the set and stay swept, matching
	// the database guard's fail-open on a missing row.
	const pausedOwners = new Set<string>();
	// Owners whose plan grants `delivery`. A Free (including live-trial) owner
	// still scans and queues below, but never sends a link-bearing reminder:
	// M2-3 — a non-delivering owner queues instead of sending.
	const deliveryCapableOwners = new Set<string>();
	if (rows.length > 0) {
		try {
			const { data: entitlementRowsData, error: entitlementError } = await admin
				.from("account_entitlements")
				.select(
					"owner_id,status,trial_started_at,trial_ends_at,plan,paid_until,renewal_reminder_sent_for,trial_reminder_sent_for,trial_lapsed_notice_sent_at,created_at,updated_at",
				)
				.in(
					"owner_id",
					rows.map((row) => row.user_id),
				);
			if (!entitlementError) {
				for (const entitlementRow of entitlementRowsData ?? []) {
					const entitlement = rowToEntitlement(entitlementRow);
					const status = effectiveStatus(entitlement, now.getTime());
					if (!isReminderSendingAllowed(entitlement, now.getTime())) {
						pausedOwners.add(entitlement.ownerId);
					}
					if (hasCapability({ status, plan: entitlement.plan }, "delivery")) {
						deliveryCapableOwners.add(entitlement.ownerId);
					}
				}
			}
		} catch {
			// Fail open for the scan (the next tick retries), but delivery stays
			// fail-closed below: an owner absent from `deliveryCapableOwners`
			// never sends a link-bearing reminder.
		}
	}

	const deadline = Date.now() + budgetMs;
	let processed = 0;
	for (const row of rows) {
		// Always make progress: check the budget only once a workspace has been
		// swept, so a single slow workspace can never stall the cursor.
		if (processed > 0 && Date.now() >= deadline) {
			summary.truncated = true;
			break;
		}
		const userId = row.user_id;
		summary.workspaceCount += 1;
		if (pausedOwners.has(userId)) {
			// Lapsed trial/paid period: skip scan, queue and send entirely. The
			// cursor still advances and any queued events stay queued for when
			// the account upgrades. No `reminder_runs` row is written because
			// nothing ran.
			summary.pausedCount += 1;
			summary.nextCursor = userId;
			processed += 1;
			continue;
		}
		let scannedCount = 0;
		let queuedCount = 0;
		let escalatedCount = 0;
		try {
			const batch = await runReminderBatch(admin, userId, { date: today });
			scannedCount = batch.scannedCount;
			queuedCount = batch.queuedCount;
			escalatedCount = batch.escalatedCount;

			let sentCount = 0;
			let skippedCount = 0;
			let note: string | null = null;
			// M2-3: a reminder email carries the public link, so it is delivery.
			// A Free/trial owner never sends; its events stay `queued`.
			const canDeliver = deliveryCapableOwners.has(userId);
			if (sendWindowOpen && canDeliver) {
				const delivery = await sendQueuedEmails(admin, userId, {
					maxSends: Math.max(0, sendBudget - summary.sentCount),
					deliveryAllowed: true,
				});
				sentCount = delivery.sent;
				skippedCount = delivery.skipped;
				note = (delivery as { reason?: string }).reason ?? "Automatic sweep.";
			} else if (sendEnabled && !canDeliver) {
				note =
					"Delivery is not included in this account's plan; queued until an upgrade.";
			} else if (sendEnabled) {
				note =
					"Outside the 08:00–18:00 WAT reminder window; queued for the next in-window tick.";
			} else {
				note = `Automatic sending is off (${SEND_SWITCH}).`;
			}

			const { error: runError } = await admin.from("reminder_runs").insert({
				owner_id: userId,
				run_date: today,
				status: "completed",
				scanned_count: scannedCount,
				queued_count: queuedCount,
				sent_count: sentCount,
				escalated_count: escalatedCount,
				notes: note,
				created_at: timestamp,
				updated_at: timestamp,
			});
			if (runError) throw runError;

			summary.scannedCount += scannedCount;
			summary.queuedCount += queuedCount;
			summary.sentCount += sentCount;
			summary.skippedCount += skippedCount;
		} catch (error) {
			summary.failedCount += 1;
			summary.errors.push(`${userId}: ${formatErrorMessage(error)}`);
			// Best-effort failure bookkeeping; never mask the original error.
			try {
				await admin.from("reminder_runs").insert({
					owner_id: userId,
					run_date: today,
					status: "failed",
					scanned_count: scannedCount,
					queued_count: queuedCount,
					sent_count: 0,
					escalated_count: escalatedCount,
					notes: formatErrorMessage(error).slice(0, 500),
					created_at: timestamp,
					updated_at: timestamp,
				});
			} catch {
				// Ignore: the failure is already reported in the summary.
			}
		}
		summary.nextCursor = userId;
		processed += 1;
	}

	// A short page means this was the last window: wrap so the next tick starts
	// from the front. An exactly-full page keeps the cursor; the following tick
	// returns an empty (short) page and wraps then.
	if (!summary.truncated && rows.length < batchSize) {
		summary.nextCursor = null;
	}

	return summary;
}
