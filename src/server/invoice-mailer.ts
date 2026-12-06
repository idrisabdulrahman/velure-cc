import { Resend } from "resend";
import { formatInvoiceDate, formatMoney } from "#/features/invoices/format";
import { recordInvoiceAudit } from "./data/audit";
import { isInvoiceIssued } from "./data/invoice-numbering";
import {
	captureIssueRateColumnsForWrite,
	mapInvoice,
	rowToInvoiceDoc,
} from "./data/invoices";
import type { Supabase } from "./data/workspaces";
import { ownersWithDeliveryCapability } from "./delivery-gate";
import {
	resolveSellerDisplayName,
	resolveSellerReplyTo,
} from "./email-reply-to";
import { getServerEnv } from "./env";
import { createExchangeRateCache } from "./exchange-rate";
import { renderInvoiceEmail } from "./invoice-email-template";
import { renderInvoicePdf } from "./pdf";
import { getSupabaseAdminClient } from "./supabase";

function invoiceFacts(invoice: ReturnType<typeof mapInvoice>): string[] {
	const facts: string[] = [];
	if (typeof invoice.total === "number") {
		facts.push(
			`Amount: ${formatMoney(invoice.total, invoice.currency ?? "NGN")}`,
		);
	}
	if (invoice.dueDate) {
		facts.push(
			`Due date: ${formatInvoiceDate(invoice.dueDate, invoice.dateFormat)}`,
		);
	}
	if (invoice.customerPoNumber?.trim()) {
		facts.push(`PO: ${invoice.customerPoNumber.trim()}`);
	}
	return facts;
}

/**
 * M2-2 — the server-only system mint.
 *
 * The scheduled dispatch runs with the service-role client and no end-user JWT,
 * so it cannot call the user-session `mint_invoice_token` RPC. It only mints a
 * `scheduled` (un-issued) row after `ownersWithDeliveryCapability` already
 * checked the owner, so a direct update is safe. An issued token-less row is
 * left to the user-session RPC — the only sanctioned issued-row path — and
 * returns null here.
 */
async function mintInvoiceTokenForSystem(
	client: Supabase,
	workspaceId: string,
	invoiceId: string,
): Promise<string | null> {
	const { data: row, error } = await client
		.from("invoices")
		.select("*")
		.eq("id", invoiceId)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (error) throw error;
	if (!row) return null;
	const doc = rowToInvoiceDoc(row as never);
	if (doc.token) return doc.token;
	if (isInvoiceIssued(doc)) return null;

	const token = `pub-${crypto.randomUUID()}`;
	const { data: updated, error: updateError } = await client
		.from("invoices")
		.update({ token, updated_at: new Date().toISOString() } as never)
		.eq("id", invoiceId)
		.eq("workspace_id", workspaceId)
		.is("token", null)
		.select("token")
		.maybeSingle();
	if (updateError) throw updateError;
	if (updated?.token) return updated.token;

	const { data: refreshed } = await client
		.from("invoices")
		.select("token")
		.eq("id", invoiceId)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	return refreshed?.token ?? null;
}

export async function sendInvoiceWithResend(
	invoice: ReturnType<typeof mapInvoice>,
	to: string,
	source: "invoice_share" | "scheduled",
) {
	const key = getServerEnv("RESEND_API_KEY");
	if (!key) throw new Error("RESEND_API_KEY is missing on the server.");
	const publicUrl = `${getServerEnv("SITE_URL") ?? ""}/i/${invoice.token}`;
	const proforma = invoice.documentType === "proforma";
	const documentName = proforma ? "pro-forma invoice" : "invoice";
	const documentLabel = proforma ? "Pro-forma invoice" : "Invoice";
	const pdf = await renderInvoicePdf(invoice as never);
	const message = await renderInvoiceEmail({
		documentLabel,
		documentName,
		invoiceNumber: invoice.invoiceNumber,
		customerName: invoice.customerName,
		publicUrl,
		facts: invoiceFacts(invoice),
		businessName: resolveSellerDisplayName(invoice),
	});
	const result = await new Resend(key).emails.send({
		from:
			getServerEnv("RESEND_FROM_EMAIL") ?? "Invoicly <onboarding@resend.dev>",
		to,
		// EML-08: a reply reaches the seller whose invoice this is.
		replyTo: resolveSellerReplyTo(invoice),
		subject: `${proforma ? "Pro-forma" : "Invoice"} ${invoice.invoiceNumber}`,
		text: message.text,
		html: message.html,
		attachments: [
			{
				filename: `${invoice.invoiceNumber}.pdf`,
				content: Buffer.from(pdf),
				contentType: "application/pdf",
			},
		],
		tags: [
			{ name: "source", value: source },
			{ name: "invoice_id", value: invoice.id },
		],
	});
	if (result.error) throw result.error;
	return result.data?.id ?? null;
}

/**
 * M-2: how far a scheduled row is pushed forward when its owner cannot deliver
 * (or it is otherwise not deliverable) so it cannot occupy the bounded dispatch
 * window forever. The row stays `scheduled` and is retried after an upgrade.
 */
const SCHEDULED_RETRY_PARK_MS = 60 * 60_000;

/**
 * M-2: move a non-deliverable scheduled row out of the current window. Guarded
 * by the row's `schedule_version` so a concurrent lease claim is never
 * clobbered. A row with no version (for example a manually-edited row) still
 * must not hold the bounded window forever, so it is parked under an alternate
 * guard: the exact `scheduled_at` read from the window, which the same
 * optimistic compare-and-set protects.
 */
async function parkScheduledRow(
	client: Supabase,
	row: {
		id: string;
		schedule_version: string | null;
		scheduled_at: string | null;
	},
	now: Date,
) {
	const parkedAt = new Date(
		now.getTime() + SCHEDULED_RETRY_PARK_MS,
	).toISOString();
	if (!row.schedule_version) {
		// Alternate park guard (auditor #3): there is no lease version to
		// compare-and-set on, so guard on the exact `scheduled_at` we read. A
		// concurrent claim that moved the row off that timestamp is not
		// clobbered.
		if (!row.scheduled_at) return;
		await client
			.from("invoices")
			.update({ scheduled_at: parkedAt } as never)
			.eq("id", row.id)
			.eq("scheduled_at", row.scheduled_at);
		return;
	}
	await client
		.from("invoices")
		.update({ scheduled_at: parkedAt } as never)
		.eq("id", row.id)
		.eq("schedule_version", row.schedule_version);
}

export async function dispatchScheduledInvoiceEmails(now = new Date()) {
	const client = getSupabaseAdminClient();
	// M-2: a stable order (earliest due first, then id) so the bounded window is
	// deterministic and parked rows cannot starve newer due ones.
	const { data, error } = await client
		.from("invoices")
		.select("*")
		.eq("status", "scheduled")
		.lte("scheduled_at", now.toISOString())
		.is("deleted_at", null)
		.is("canceled_at", null)
		.order("scheduled_at", { ascending: true })
		.order("id", { ascending: true })
		.limit(50);
	if (error) throw error;
	// M2-3: a scheduled email carries the public link, so it is delivery. Read
	// each workspace owner and the owners that may deliver in one batched query.
	// A non-delivering owner's invoice stays scheduled (queued) and is retried
	// after an upgrade — never sent with a link the account cannot hand out.
	const workspaceIds = [
		...new Set(
			(data ?? []).map((row) => String(row.workspace_id ?? "")).filter(Boolean),
		),
	];
	const ownerByWorkspace = new Map<string, string>();
	if (workspaceIds.length > 0) {
		const { data: workspaceRows } = await client
			.from("workspaces")
			.select("id,owner_id")
			.in("id", workspaceIds);
		for (const workspaceRow of workspaceRows ?? []) {
			ownerByWorkspace.set(workspaceRow.id, workspaceRow.owner_id);
		}
	}
	const deliveryOwners = await ownersWithDeliveryCapability(
		client as never,
		[...ownerByWorkspace.values()],
		now.getTime(),
	);

	// H-1: one per-request cache for the whole tick, so one currency is fetched
	// once even when many scheduled invoices share it (`AGENTS.md` §10).
	const rateCache = createExchangeRateCache();

	let sent = 0;
	for (const row of data ?? []) {
		const ownerId = ownerByWorkspace.get(String(row.workspace_id));
		if (!ownerId || !deliveryOwners.has(ownerId)) {
			// M-2: the row stays queued but is parked so it cannot permanently
			// occupy the window and starve deliverable rows behind it.
			await parkScheduledRow(client as never, row as never, now);
			continue;
		}
		const invoice = mapInvoice(rowToInvoiceDoc(row as never));
		const to = (
			invoice.compliance?.buyer as { email?: string } | undefined
		)?.email?.trim();
		if (!to || !invoice.scheduleVersion || !row.user_id) {
			// Same anti-starvation reason: a row that can never send (no
			// recipient / version / owner) must not hold a window slot forever.
			await parkScheduledRow(client as never, row as never, now);
			continue;
		}
		// M2-2: mint the public token at first delivery, BEFORE the lease claim
		// and the send. An existing token is kept byte-for-byte. This job already
		// checked the workspace owner's delivery in the batched read above.
		if (!invoice.token) {
			const token = await mintInvoiceTokenForSystem(
				client as never,
				String(row.workspace_id),
				invoice.id,
			);
			if (!token) continue;
			invoice.token = token;
		}
		const leaseVersion = crypto.randomUUID();
		const leaseUntil = new Date(now.getTime() + 5 * 60_000).toISOString();
		const { data: claimed } = await client
			.from("invoices")
			.update({ schedule_version: leaseVersion, scheduled_at: leaseUntil })
			.eq("id", invoice.id)
			.eq("schedule_version", invoice.scheduleVersion)
			.lte("scheduled_at", now.toISOString())
			.select("id")
			.maybeSingle();
		if (!claimed) continue;
		try {
			// H-1: capture the live exchange rate BEFORE the issuing write (and
			// before the email). A capture failure throws here, so the catch
			// reschedules without sending — no duplicate delivery on a retry.
			const rateColumns = await captureIssueRateColumnsForWrite(invoice, {
				cache: rateCache,
			});
			if (rateColumns) {
				invoice.exchangeRate = rateColumns.exchangeRate ?? undefined;
				invoice.exchangeRateSource =
					rateColumns.exchangeRateSource ?? undefined;
				invoice.exchangeRateCapturedAt =
					rateColumns.exchangeRateCapturedAt ?? undefined;
			}
			const providerMessageId = await sendInvoiceWithResend(
				invoice,
				to,
				"scheduled",
			);
			const timestamp = now.toISOString();
			await client
				.from("invoices")
				.update({
					status: "unpaid",
					scheduled_at: null,
					schedule_version: null,
					finalized_at: timestamp,
					delivered_at: timestamp,
					updated_at: timestamp,
					...(rateColumns
						? {
								exchange_rate: rateColumns.exchangeRate,
								exchange_rate_source: rateColumns.exchangeRateSource,
								exchange_rate_captured_at:
									rateColumns.exchangeRateCapturedAt === null
										? null
										: new Date(
												rateColumns.exchangeRateCapturedAt,
											).toISOString(),
							}
						: {}),
					lifecycle: {
						...(invoice.lifecycle ?? {}),
						sentAt: now.getTime(),
						emailDeliveredAt: now.getTime(),
					},
				} as never)
				.eq("id", invoice.id)
				.eq("schedule_version", leaseVersion);
			await client.from("invoice_delivery_events").insert({
				workspace_id: String(row.workspace_id),
				owner_id: row.user_id,
				invoice_id: invoice.id,
				channel: "email",
				provider: "resend",
				provider_message_id: providerMessageId ?? "",
				recipient: to,
				status: "sent",
				sent_at: timestamp,
				public_url: `${getServerEnv("SITE_URL") ?? ""}/i/${invoice.token}`,
			} as never);
			// C3: the scheduled send is this invoice's first crossing into
			// issued (delivered_at + lifecycle.sentAt are set above), so it is
			// logged as an issuance through the ONE audit service. This is a
			// system job: the owner's active workspace may not match the row,
			// hence the server-only `workspaceId` option. Nested try/catch on
			// purpose — an audit failure must never fall into the reschedule
			// branch below, which would re-send an email that already went out.
			try {
				await recordInvoiceAudit(
					client,
					String(row.user_id),
					{
						action: "invoice.send",
						resourceId: invoice.id,
						actor: { type: "system", id: "invoice-mailer:scheduled" },
						before: { status: row.status, scheduledAt: row.scheduled_at },
						after: {
							status: "unpaid",
							deliveredAt: timestamp,
							providerMessageId: providerMessageId ?? null,
						},
						message: "Scheduled invoice email sent (system job).",
					},
					{ workspaceId: String(row.workspace_id) },
				);
			} catch {
				// The send itself succeeded; the DB triggers still refuse any
				// later mutation of this now-issued row, so losing only the
				// audit row is the least-bad outcome here.
			}
			sent++;
		} catch {
			await client
				.from("invoices")
				.update({ scheduled_at: now.toISOString() })
				.eq("id", invoice.id)
				.eq("schedule_version", leaseVersion);
		}
	}
	return { sent, scanned: data?.length ?? 0 };
}
