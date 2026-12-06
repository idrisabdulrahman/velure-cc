import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { TRIAL_INVOICE_CAP } from "#/lib/entitlement";
import { useEntitlement } from "#/lib/use-entitlement";

/**
 * Account-level trial state in the dashboard shell. Owners see a countdown
 * while the trial is live and a read-only notice once it lapses or the invoice
 * ceiling is reached. The banner is a UX affordance only — the database guard
 * is what actually refuses writes.
 */
export function AccountTrialBanner() {
	const { status, readOnlyReason, trialDaysRemaining, entitlement } =
		useEntitlement();

	if (status === "expired") {
		const hitCeiling = readOnlyReason === "invoice_limit";
		return (
			<div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-warn-line bg-warn-soft px-4 py-3 text-[13px] leading-5 text-ink">
				<span className="font-semibold">
					{hitCeiling
						? `You have used all ${TRIAL_INVOICE_CAP} trial invoices.`
						: "Your free trial ended."}
				</span>
				<span className="text-ink-2">
					The workspace is read-only{hitCeiling ? " until you upgrade" : ""}.
					Automatic reminders and recurring drafts are paused. Reading, exports
					and workspace switching still work.
				</span>
				<Link
					to="/settings"
					className="ml-auto inline-flex items-center gap-1 rounded-md border border-warn-line bg-paper px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:bg-paper-2"
				>
					Upgrade to keep editing
					<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
				</Link>
			</div>
		);
	}

	if (status === "trial") {
		const used =
			typeof entitlement?.issuedInvoiceCount === "number"
				? entitlement.issuedInvoiceCount
				: null;
		// `status === "trial"` already excludes the ceiling, so remaining >= 1.
		const remaining = used === null ? null : TRIAL_INVOICE_CAP - used;
		const nearCap = remaining !== null && remaining <= 2;
		const daysLabel =
			trialDaysRemaining === 1
				? "1 day left"
				: `${trialDaysRemaining} days left`;
		const usageLabel =
			used === null
				? `up to ${TRIAL_INVOICE_CAP} invoices`
				: nearCap
					? `${remaining} of ${TRIAL_INVOICE_CAP} trial invoices left`
					: `${used} of ${TRIAL_INVOICE_CAP} trial invoices used`;
		return (
			<div
				className={`mb-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[10px] border px-4 py-2.5 text-[13px] leading-5 text-ink ${
					nearCap
						? "border-warn-line bg-warn-soft"
						: "border-info-line bg-info-soft"
				}`}
			>
				<span className="font-semibold">Free trial</span>
				<span className="text-ink-2">
					{daysLabel} · {usageLabel}
				</span>
				<Link
					to="/settings"
					className="ml-auto text-xs font-semibold text-info underline decoration-info/40 underline-offset-4 hover:decoration-info"
				>
					Upgrade
				</Link>
			</div>
		);
	}

	return null;
}
