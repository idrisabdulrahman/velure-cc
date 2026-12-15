import { createFileRoute } from "@tanstack/react-router";
import {
	MarketingShell,
	SplitSection,
} from "#/components/marketing/MarketingLayout";
import { PricingCards } from "#/components/marketing/PricingSection";
import { buildPricingSchema, PRICING_URL } from "#/lib/pricing-schema";

export const Route = createFileRoute("/pricing")({
	// Own metadata plus Product/Offer JSON-LD so both crawlers and AI answer
	// engines can quote the plans and their real naira amounts.
	head: () => ({
		meta: [
			{ title: "Pricing — Invoicly" },
			{
				name: "description",
				content:
					"Two plans in naira: Starter at ₦6,000/month to send invoices and share public links, Pro at ₦14,000/month to add your accountant and teammates. 14-day trial, no credit card.",
			},
			{ property: "og:title", content: "Pricing — Invoicly" },
			{
				property: "og:description",
				content:
					"Starter to send the invoice, Pro to share the work. Naira pricing, monthly or annual, no auto-renew.",
			},
			{ property: "og:type", content: "website" },
			{ property: "og:url", content: PRICING_URL },
			{ name: "twitter:card", content: "summary" },
			{ "script:ld+json": buildPricingSchema() },
		],
		links: [{ rel: "canonical", href: PRICING_URL }],
	}),
	component: PricingPage,
});

/** getinboxzero.com's /pricing shape: centered heading + reassurance line +
 * the two purchasable tiers (Starter and Pro), each monthly or annual. */
function PricingPage() {
	return (
		<MarketingShell>
			<section className="px-5 pb-16 pt-[64px] sm:px-7">
				<div className="mx-auto max-w-[46ch] text-center">
					<h1
						className="hm-display font-medium text-[clamp(1.875rem,3.6vw,2.75rem)] leading-[1.12] tracking-[-0.025em]"
						data-fade-scroll
					>
						Try Invoicly free, then pick a plan.
					</h1>
					<p className="hm-lede mx-auto mt-4">
						Two plans, naira pricing — monthly or annual. No hidden fees. No
						lock-in.
					</p>
				</div>
				{/* Tier names are `h2` on this page: its own title is the `h1`. */}
				<PricingCards headingLevel="h2" />
				<p className="mt-6 text-center text-sm font-medium text-[var(--hm-ink-2)]">
					{
						"Every account starts with a 14-day trial of up to 10 invoices. No credit card required."
					}
				</p>
				<p className="mx-auto mt-3 max-w-[64ch] text-center text-[13.5px] leading-6 text-[var(--hm-ink-3)]">
					When the 14-day trial ends or the 10-invoice limit is reached, your
					workspace becomes read-only until you upgrade — your data stays
					readable and exports keep working. Starter adds sending the invoice
					and sharing its public link; Pro adds inviting your accountant and
					teammates. Plans are one-time naira payments by card or bank transfer:
					no auto-renew, and we email you before access lapses. Bank transfer
					collection is in pilot and switches on per workspace as Bachs accounts
					are verified.
				</p>
			</section>
			<SplitSection
				kicker="Plan fit"
				title="Starter to send, Pro to share the work."
				body="Both plans cover the finance loop — invoicing, getting paid, and the records that back it up. Starter adds delivery; Pro adds team roles. Start with the free trial; upgrade only when you need a paid feature."
				points={[
					"Starter: send the invoice email, share its public link, and download the hosted PDF.",
					"Getting paid: bank transfer collection in pilot, recurring invoices, and automatic payment reminders.",
					"Accountant-ready records: tax summaries, customer ledgers, and CSV exports.",
					"Pro: invite your accountant as a viewer, or your teammates as members.",
					"Monthly or annual, in naira — a one-time payment with no auto-renew.",
				]}
			/>
		</MarketingShell>
	);
}
