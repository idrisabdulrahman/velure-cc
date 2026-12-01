import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import {
	MarketingShell,
	SplitSection,
} from "#/components/marketing/MarketingLayout";
import {
	PricingCards,
	PricingToggle,
} from "#/components/marketing/PricingSection";

export const Route = createFileRoute("/pricing")({
	component: PricingPage,
});

/** getinboxzero.com's /pricing shape: centered heading + reassurance line +
 * frequency toggle + the single plan card carrying its trial CTA. */
function PricingPage() {
	const [annual, setAnnual] = useState(true);

	return (
		<MarketingShell>
			<section className="px-5 pb-16 pt-[64px] sm:px-7">
				<div className="mx-auto max-w-[46ch] text-center">
					<h1
						className="hm-display font-medium text-[clamp(1.875rem,3.6vw,2.75rem)] leading-[1.12] tracking-[-0.025em]"
						data-fade-scroll
					>
						Try Invoicly free, then go Pro.
					</h1>
					<p className="hm-lede mx-auto mt-4">
						Naira pricing, one plan. No hidden fees. No lock-in.
					</p>
				</div>
				<div className="mt-8">
					<PricingToggle annual={annual} onChange={setAnnual} />
				</div>
				<PricingCards annual={annual} />
				<p className="mt-6 text-center text-sm font-medium text-[var(--hm-ink-2)]">
					{
						"Every account starts with a 14-day trial of up to 10 invoices. No credit card required."
					}
				</p>
				<p className="mx-auto mt-3 max-w-[64ch] text-center text-[13.5px] leading-6 text-[var(--hm-ink-3)]">
					When the 14-day trial ends or the 10-invoice limit is reached, your
					workspace becomes read-only until you upgrade — your data stays
					readable and exports keep working. Pro is a one-time naira payment by
					card or bank transfer: no auto-renew, and we email you before access
					lapses. Bank transfer collection is in pilot and switches on per
					workspace as Bachs accounts are verified. QuickBooks and Xero
					connections are coming later.
				</p>
			</section>
			<SplitSection
				kicker="Plan fit"
				title="One plan. Everything Invoicly does today."
				body="Pro covers the whole finance loop — invoicing, getting paid, and the records that back it up — with no second tier to compare."
				points={[
					"Professional invoices: clients, VAT and WHT, PDFs, and public invoice links.",
					"Getting paid: bank transfer collection in pilot, recurring invoices, and automatic payment reminders.",
					"Accountant-ready records: tax summaries, customer ledgers, and CSV exports.",
					"One plan, one price — a one-time naira payment with no auto-renew.",
				]}
			/>
		</MarketingShell>
	);
}
