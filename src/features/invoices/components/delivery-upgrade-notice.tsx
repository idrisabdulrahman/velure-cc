import { Link } from "@tanstack/react-router";
import { PLAN_ANNUAL_PRICES_NGN, PLAN_PRICES_NGN } from "#/lib/entitlement";

function naira(value: number) {
	return `₦${new Intl.NumberFormat("en-NG").format(value)}`;
}

/**
 * M2 — the honest delivery upgrade prompt.
 *
 * Names both plans that actually include delivery, with the decided monthly and
 * annual prices, and links to the now-purchasable tiers. It never claims an
 * unbuilt capability (Pro's multi-currency/AI/CRM stay unadvertised).
 */
export function DeliveryUpgradeNotice({
	className = "",
}: {
	className?: string;
}) {
	return (
		<div
			className={`rounded-md border border-rule bg-paper-2 p-3 ${className}`.trim()}
			role="note"
		>
			<p className="text-sm font-medium text-ink">Delivery is a paid feature</p>
			<p className="mt-1 text-xs leading-5 text-ink-2">
				Creating, previewing and issuing invoices is free. Sending the invoice
				email and sharing its public link are part of{" "}
				<span className="font-medium text-ink">
					Starter ({naira(PLAN_PRICES_NGN.starter)}/month or{" "}
					{naira(PLAN_ANNUAL_PRICES_NGN.starter)}/year)
				</span>{" "}
				and{" "}
				<span className="font-medium text-ink">
					Pro ({naira(PLAN_PRICES_NGN.pro)}/month or{" "}
					{naira(PLAN_ANNUAL_PRICES_NGN.pro)}/year)
				</span>
				. Starter adds delivery. Pro adds delivery plus member invitations.
				Plans can be billed monthly or annually.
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
