import { createFileRoute } from "@tanstack/react-router";
import {
	FeatureGrid,
	LedgerPreview,
	MarketingHero,
	MarketingShell,
	MetricsStrip,
	SplitSection,
} from "#/components/marketing/MarketingLayout";

export const Route = createFileRoute("/features")({
	// Own metadata: without this the route inherits the root "Invoicly" title
	// and ships no description, so every public page looks identical to a
	// crawler and to an AI answer engine.
	head: () => ({
		meta: [
			{ title: "Features — Invoicly" },
			{
				name: "description",
				content:
					"Invoicing, client records, payment reminders, VAT and WHT fields, PDF delivery and accountant-ready exports in one workspace for Nigerian businesses.",
			},
			{ property: "og:title", content: "Features — Invoicly" },
			{
				property: "og:description",
				content:
					"Create invoices, track what is owed, and export clean records for your accountant — built for Nigerian tax and payment habits.",
			},
			{ property: "og:type", content: "website" },
			{ property: "og:url", content: "https://invoicly.cv/features" },
			{ name: "twitter:card", content: "summary" },
		],
		links: [{ rel: "canonical", href: "https://invoicly.cv/features" }],
	}),
	component: FeaturesPage,
});

function FeaturesPage() {
	return (
		<MarketingShell>
			<MarketingHero
				kicker="Features"
				title="Invoice operations without spreadsheet debt."
				description="Create professional invoices in minutes, track unpaid invoices without spreadsheets, and keep every client record close to the money it affects."
			>
				<LedgerPreview />
			</MarketingHero>
			<FeatureGrid
				items={[
					{
						title: "Create professional invoices in minutes.",
						description:
							"Compose line items, taxes, due dates, customer details, payment notes, and branded PDF output from one focused editor.",
					},
					{
						title: "Track unpaid invoices without spreadsheets.",
						description:
							"Search, filter, duplicate, and update statuses from one ledger-style workspace built for weekly finance work.",
					},
					{
						title: "Queue payment reminders that send themselves.",
						description:
							"Queue pre-due, due-date, and overdue reminders from one place. The scheduler sends each one automatically when it falls due — you review the trail, not the outbox.",
					},
					{
						title: "Nigeria-ready VAT and WHT support.",
						description:
							"Model VAT, WHT deductions, TIN checks, CAC RC fields, and foreign-currency notices before invoices leave your team.",
					},
					{
						title: "Draft line items with AI.",
						description:
							"Describe the work and a Pro workspace can propose line items for you. Every suggestion is labelled, removable, and draft-only — the tax engine still computes every amount on save.",
					},
					{
						title:
							"Keep clients, payment terms, and invoice history in one place.",
						description:
							"Store client contacts, billing terms, tax IDs, currency, internal notes, and invoice history together.",
					},
				]}
			/>
			<MetricsStrip
				metrics={[
					{ value: "1", label: "billing command center" },
					{ value: "3", label: "reminder stages" },
					{ value: "NG", label: "tax-first setup" },
				]}
			/>
			<SplitSection
				kicker="Workflow"
				title="Built around invoice movement."
				body="Invoicly treats invoicing as an operating loop: create, validate, send, follow up, export, sync. Small enough for owners, structured enough for finance teams."
				points={[
					"Draft and duplicate repeat invoices without rebuilding client context.",
					"See paid, open, overdue, draft, canceled, and scheduled work clearly.",
					"Generate accountant-ready CSV exports for tax summaries and ledgers.",
					"Keep public invoice links separate from internal workspace controls.",
				]}
			/>
		</MarketingShell>
	);
}
