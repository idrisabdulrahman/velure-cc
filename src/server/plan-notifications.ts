import { createHash } from "node:crypto";
import { Resend } from "resend";
import { formatMoney } from "#/features/invoices/format";
import { escapeHtml, logEmailDeliveryFailure } from "./email-delivery";
import { getServerEnv } from "./env";
import { getMemberDirectoryPool } from "./member-directory";

/**
 * Purchase confirmation for the one-time Invoicly Pro plan.
 *
 * The Bachs webhook is the fulfilment source of truth but it is not a message
 * to the buyer: Bachs emails the *merchant* a "payment received" notice and the
 * payer its own receipt, so without this the upgrading account hears nothing
 * from Invoicly itself. A successful `checkout.completed` therefore also emails
 * the account owner that Pro is active.
 *
 * Server-only (it holds the Resend SDK and the Better Auth identity pool) and
 * best-effort: Resend delivery is not the money path, so every failure is
 * logged and swallowed and can never fail fulfilment or trigger a Bachs retry
 * (`payment-notifications.ts` keeps the same contract). The migration's
 * `grant_plan_entitlement` stays the single authority for the entitlement.
 */

export type PlanActivatedNotice = {
	/** Better Auth id of the account that gained Pro. */
	ownerId: string;
	/** Bachs checkout id; the stable per-purchase idempotency anchor. */
	checkoutId: string;
	plan: string;
	period: string;
	/** Whole NGN, as charged (for example 115200). */
	amount: number;
	/** ISO 8601 instant the paid period ends, after fulfilment. */
	paidUntil: string;
};

/**
 * The account owner's email. `better_auth."user"` is not exposed through
 * PostgREST, so this read uses the server's own Postgres pool (the same
 * lifecycle `#/lib/auth` and `payment-notifications.ts` use). An owner whose
 * identity row is gone resolves to `null` and the caller sends nothing.
 */
async function resolveOwnerEmail(ownerId: string): Promise<string | null> {
	const { rows } = await getMemberDirectoryPool().query(
		`select u."email" as email
		   from better_auth."user" u
		  where u."id" = $1
		  limit 1`,
		[ownerId],
	);
	const email = (rows?.[0] as { email?: unknown } | undefined)?.email;
	return typeof email === "string" && email.trim() ? email.trim() : null;
}

function planLabel(plan: string) {
	return plan === "pro" ? "Invoicly Pro" : "your Invoicly plan";
}

/** UTC calendar date; the exact expiry instant is not the user's concern. */
function formatPaidUntil(paidUntil: string) {
	const date = new Date(paidUntil);
	if (Number.isNaN(date.getTime())) return paidUntil;
	return new Intl.DateTimeFormat("en-GB", {
		day: "numeric",
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	}).format(date);
}

/** Deterministic per-checkout key so a Bachs redelivery cannot double-send. */
function idempotencyKey(checkoutId: string) {
	return createHash("sha256")
		.update(`plan-activated:${checkoutId}`)
		.digest("hex");
}

export async function notifyPlanActivated(input: PlanActivatedNotice) {
	try {
		const to = await resolveOwnerEmail(input.ownerId);
		if (!to) return;
		const apiKey = getServerEnv("RESEND_API_KEY");
		const from = getServerEnv("RESEND_FROM_EMAIL");
		if (!apiKey || !from) {
			console.error(
				"Cannot send a plan-activated email: RESEND_API_KEY or RESEND_FROM_EMAIL is missing.",
			);
			return;
		}
		const name = planLabel(input.plan);
		const amount = formatMoney(input.amount, "NGN", {
			currencyDisplay: "symbol",
		});
		const until = formatPaidUntil(input.paidUntil);
		const period = input.period === "annual" ? "annual" : "monthly";
		const settingsUrl = `${getServerEnv("SITE_URL") ?? ""}/settings`;
		const result = await new Resend(apiKey).emails.send(
			{
				from,
				to,
				subject: `${name} is active`,
				text: [
					`Thanks for upgrading — your ${name} plan is active until ${until}.`,
					`Payment received: ${amount} for the ${period} period.`,
					"Invoicly does not auto-renew, so nothing is charged again automatically.",
					`We will email you before your access lapses. Manage your plan: ${settingsUrl}`,
				].join("\n\n"),
				html: `<div style="font-family:Arial,sans-serif;color:#111;line-height:1.5"><h2>${name} is active</h2><p>Thanks for upgrading — your <strong>${name}</strong> plan is active until <strong>${escapeHtml(until)}</strong>.</p><p>Payment received: <strong>${escapeHtml(amount)}</strong> for the ${escapeHtml(period)} period.</p><p>Invoicly does not auto-renew, so nothing is charged again automatically.</p><p>We will email you before your access lapses. <a href="${escapeHtml(settingsUrl)}">Manage your plan</a></p></div>`,
				tags: [{ name: "source", value: "plan-activated" }],
			},
			{ idempotencyKey: idempotencyKey(input.checkoutId) },
		);
		if (result.error) throw result.error;
	} catch (error) {
		logEmailDeliveryFailure("plan-activated", error);
	}
}
