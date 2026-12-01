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
	const { status, readOnlyReason, trialDaysRemaining } = useEntitlement();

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
					Reading, exports, and workspace switching still work.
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
		return (
			<div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[10px] border border-info-line bg-info-soft px-4 py-2.5 text-[13px] leading-5 text-ink">
				<span className="font-semibold">Free trial</span>
				<span className="text-ink-2">
					{trialDaysRemaining === 1
						? "1 day left."
						: `${trialDaysRemaining} days left.`}{" "}
					Up to {TRIAL_INVOICE_CAP} invoices. Full access until then, then
					read-only.
				</span>
				<Link
					to="/settings"
					className="ml-auto text-xs font-semibold text-info underline decoration-info/40 underline-offset-4 hover:decoration-info"
				>
					View plan
				</Link>
			</div>
		);
	}

	return null;
}
