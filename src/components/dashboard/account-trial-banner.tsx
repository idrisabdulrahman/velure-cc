import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { useEntitlement } from "#/lib/use-entitlement";

/**
 * Account-level trial state in the dashboard shell. Owners see a countdown
 * while the trial is live and a read-only notice once it lapses. The banner is
 * a UX affordance only — the database guard is what actually refuses writes.
 */
export function AccountTrialBanner() {
	const { status, trialDaysRemaining } = useEntitlement();

	if (status === "expired") {
		return (
			<div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-warn-line bg-warn-soft px-4 py-3 text-[13px] leading-5 text-ink">
				<span className="font-semibold">Your free trial ended.</span>
				<span className="text-ink-2">
					The workspace is read-only. Reading, exports, and workspace switching
					still work.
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
					Full access until then, then read-only.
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
