import { Link } from "@tanstack/react-router";
import { ArrowRight, Check } from "lucide-react";
import { useState } from "react";
import {
	PLAN_CATALOG,
	type PlanPeriod,
	type PurchasablePlanId,
} from "#/lib/entitlement";

/**
 * Single source of truth for the two purchasable tiers. The homepage pricing
 * section (getinboxzero.com-style: heading, plan cards) and the /pricing page
 * both read from here so the numbers and the honest feature lists can never
 * drift apart.
 *
 * Both tiers are sold monthly and annually; the amount comes from the shared
 * catalog (`PLAN_CATALOG`). Feature lists name only what is enforced today —
 * Starter adds delivery, Pro adds delivery plus team roles. Unbuilt capabilities
 * are never advertised (docs/DECISIONS.md honesty note).
 */

type MarketingPlan = {
	id: PurchasablePlanId;
	name: string;
	featured: boolean;
	blurb: string;
	features: string[];
};

export const plans: MarketingPlan[] = [
	{
		id: "starter",
		name: "Starter",
		featured: false,
		blurb:
			"Send the invoice and share its public link — everything the free trial does, plus delivery.",
		features: [
			"Everything in the free trial",
			"Send invoice emails and share public links",
			"Hosted PDF download for your clients",
			"VAT and WHT fields on every invoice",
			"Recurring invoices and automatic payment reminders",
			"Invoice payment tracking and history",
			"Tax summary and customer ledger CSV exports",
		],
	},
	{
		id: "pro",
		name: "Pro",
		featured: true,
		blurb:
			"Everything in Starter, plus bring your accountant and teammates into the workspace.",
		features: [
			"Everything in Starter",
			"Invite your accountant and teammates as owners, members or viewers",
			"Draft line items with AI — optional, drafts only, always reversible",
		],
	},
];

export function money(value: number) {
	return `₦${new Intl.NumberFormat("en-NG").format(value)}`;
}

function PeriodToggle({
	period,
	onChange,
}: {
	period: PlanPeriod;
	onChange: (period: PlanPeriod) => void;
}) {
	return (
		<div className="flex justify-center">
			<div
				role="group"
				aria-label="Billing period"
				className="inline-flex rounded-full border border-[var(--hm-rule)] bg-[var(--hm-paper)] p-1"
			>
				{(["monthly", "annual"] as const).map((option) => {
					const active = period === option;
					return (
						<button
							key={option}
							type="button"
							aria-pressed={active}
							onClick={() => onChange(option)}
							className={`hm-label inline-flex min-h-11 min-w-0 items-center justify-center rounded-full px-4 py-1.5 transition-colors ${
								active
									? "bg-[var(--hm-ink)] text-[var(--hm-paper)]"
									: "text-[var(--hm-ink-2)] hover:text-[var(--hm-ink)]"
							}`}
						>
							{option === "monthly" ? "Monthly" : "Annual · save 20%"}
						</button>
					);
				})}
			</div>
		</div>
	);
}

/**
 * Plan cards — one real trial CTA per card (the featured tier gets the filled
 * pill) and a monthly/annual toggle above them. Amounts come from the catalog,
 * so the cards and the checkout cannot drift.
 */
export function PricingCards({
	headingLevel = "h3",
}: {
	/**
	 * The tier-name heading level. The homepage renders the cards under its own
	 * `h2` section heading (so `h3`); `/pricing` renders them under the page
	 * `h1`, where `h2` is the correct level.
	 */
	headingLevel?: "h2" | "h3";
} = {}) {
	const [period, setPeriod] = useState<PlanPeriod>("monthly");
	const Heading = headingLevel;
	return (
		<div className="mx-auto mt-10 max-w-[880px]">
			<PeriodToggle period={period} onChange={setPeriod} />
			<div className="mt-8 grid gap-4 sm:grid-cols-2">
				{plans.map((plan) => {
					const catalog = PLAN_CATALOG[plan.id];
					const perMonth =
						period === "annual" ? catalog.annualMonthly : catalog.monthly;
					return (
						<article
							key={plan.id}
							data-fade-scroll
							className="relative flex min-w-0 flex-col rounded-[18px] border border-[var(--hm-rule)] bg-[var(--hm-paper)] p-7 shadow-[0_2px_16px_0_rgba(0,0,0,0.05)]"
						>
							<div className="flex items-center justify-between gap-3">
								<Heading className="hm-display text-lg font-medium">
									{plan.name}
								</Heading>
							</div>
							<p className="mt-1.5 max-w-[42ch] text-[13.5px] leading-6 text-[var(--hm-ink-2)]">
								{plan.blurb}
							</p>
							<p
								className="mt-6 text-[2.5rem] font-medium leading-none tracking-[-0.02em]"
								aria-live="polite"
							>
								{money(perMonth)}
								<span className="hm-display ml-1.5 text-[13px] font-normal tracking-normal text-[var(--hm-ink-3)]">
									/ month
								</span>
							</p>
							<p className="mt-2 text-xs leading-5 text-[var(--hm-ink-3)]">
								{period === "annual"
									? `${money(catalog.annual)} billed annually · save ${catalog.savingPercent}%`
									: "billed monthly"}{" "}
								· every account starts with 14 days or 10 invoices free
							</p>
							<div className="mt-7 border-t border-[var(--hm-rule-soft)] pt-6">
								<Link
									to="/auth"
									search={{ mode: "sign-up" }}
									className={`hm-btn hm-btn--xl w-full ${
										plan.featured ? "hm-btn--primary" : "hm-btn--ghost"
									}`}
								>
									Try 14 days free
									<ArrowRight className="h-4 w-4" />
								</Link>
							</div>
							<div className="mt-6 space-y-2.5">
								{plan.features.map((feature) => (
									<div
										key={feature}
										className="flex gap-2.5 text-[13.5px] leading-6 text-[var(--hm-ink-2)]"
									>
										<Check
											className="mt-1 h-4 w-4 shrink-0 text-[var(--hm-accent)]"
											aria-hidden="true"
										/>
										<span>{feature}</span>
									</div>
								))}
							</div>
						</article>
					);
				})}
			</div>
		</div>
	);
}

/**
 * Homepage pricing section — the getinboxzero.com pattern: centered heading,
 * one-line reassurance, then the tier cards with their trial CTA.
 */
export function PricingSection() {
	return (
		<section className="px-5 py-[90px] sm:px-7">
			<div className="mx-auto max-w-[1152px]">
				<div className="mx-auto max-w-[46ch] text-center">
					<p className="hm-kicker" data-fade-scroll>
						Pricing
					</p>
					<h2
						className="hm-display font-medium mt-[14px] text-[clamp(1.75rem,3.2vw,2.5rem)] leading-[1.12] tracking-[-0.025em]"
						data-fade-scroll
					>
						Try Invoicly free, then pick a plan.
					</h2>
					<p className="hm-lede mx-auto mt-3.5">
						Two plans, naira pricing — monthly or annual. Every account starts
						with a 14-day trial of up to 10 invoices. No credit card required.
					</p>
				</div>

				<PricingCards />

				<p className="mt-6 text-center text-[13.5px] text-[var(--hm-ink-3)]">
					<Link
						to="/pricing"
						className="underline decoration-[var(--hm-rule)] underline-offset-4 transition-colors hover:text-[var(--hm-ink)]"
					>
						Full pricing details
					</Link>
					<span className="mx-2">·</span>
					Plans are one-time payments with no auto-renew; bank transfer
					collection is in pilot.
				</p>
			</div>
		</section>
	);
}
