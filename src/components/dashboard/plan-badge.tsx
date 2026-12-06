import { useEntitlement } from "#/lib/use-entitlement";

/**
 * A small "Pro" pill for the dashboard shell.
 *
 * Only a paid `active` plan or an operator `internal` account (same access,
 * never expires) wears it. A live trial, a lapsed account, and the loading
 * state render nothing, so the badge never claims a plan the account does not
 * have. `useEntitlement().status` is already clock-applied, so an `active` row
 * past `paid_until` reads as `expired` here exactly as the DB guard treats it.
 */
export function PlanBadge() {
	const { status } = useEntitlement();
	if (status !== "active" && status !== "internal") return null;
	return (
		<span
			title="Invoicly Pro plan"
			className="inline-flex shrink-0 items-center rounded-full border border-brand-line bg-brand-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase leading-none tracking-[0.08em] text-brand-on-soft"
		>
			Pro
		</span>
	);
}
