import { Link } from "@tanstack/react-router";
import { PLAN_ANNUAL_PRICES_NGN, PLAN_PRICES_NGN } from "#/lib/entitlement";

function naira(value: number) {
	return `₦${new Intl.NumberFormat("en-NG").format(value)}`;
}

/**
 * G2 — the honest pipeline upgrade prompt.
 *
 * Shown when the workspace owner's plan does not grant `crm`. The server is the
 * boundary (the board route refuses a Free/Starter workspace); this only renders
 * the refusal as a clear upgrade state instead of a broken board. It names the
 * one plan that includes the pipeline and its decided monthly and annual prices,
 * and makes no claim about any capability the product has not enforced.
 */
export function PipelineUpgradeNotice() {
	return (
		<div className="rounded-md border border-rule bg-paper-2 p-4" role="note">
			<p className="text-sm font-medium text-ink">
				The pipeline is a Pro feature
			</p>
			<p className="mt-1 text-xs leading-5 text-ink-2">
				Following a customer from first contact to a quote, then an invoice, is
				part of{" "}
				<span className="font-medium text-ink">
					Pro ({naira(PLAN_PRICES_NGN.pro)}/month or{" "}
					{naira(PLAN_ANNUAL_PRICES_NGN.pro)}/year)
				</span>
				. Starter covers invoice delivery. Plans can be billed monthly or
				annually, and your data stays yours if you do not upgrade.
			</p>
			<Link
				to="/pricing"
				className="mt-2 inline-flex text-xs font-medium text-ink underline underline-offset-2"
			>
				See plans
			</Link>
		</div>
	);
}
