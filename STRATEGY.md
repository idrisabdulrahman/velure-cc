# Invoicly Strategy

## Vision

<!-- vision: author-approved 2026-12-04 -->

Invoicly exists so that a Nigerian business can run a customer relationship from the first contact to the money in the bank, with a clear trail, without stitching together three tools or losing the thread between what was promised and what was paid.
It serves the owner and small team of a Nigerian small or mid-sized business who finds customers, sells, invoices, chases payment, and hands records to an accountant.
It turns their ordinary paperwork - customers, deals, line items, VAT and WHT, delivery, payment - into one workspace where the customer, the invoice, its status and its money are the same fact everywhere.
It owns exactly one thing: the customer relationship and its trail, from the first contact to the settled invoice.

### One authority for money

Every money question has a single answer, computed once and read everywhere.
Open balance, overdue, collectible and who-may-write come from one rule that invoices, clients, reports, reminders and the database guard all share.
Money is integer minor units or an exact decimal, never a float.
Each invoice's own currency is the money authority for that invoice; a foreign-currency invoice for export work captures a live rate at issue, and the NGN equivalent is derived for reporting and tax, never a second authority.
An amount shown on one screen is the amount the customer, the reminder and the accountant's export all see.

### Honesty, evidence and a trail

A feature is labelled by what it actually does, not by what it is meant to do one day.
A mock or experimental result says so on every surface it reaches - the screen, the PDF, the email - and an invented code is prefixed so it cannot pass as an authority's code.
AI may draft line items and propose prices, and may apply its own suggestions to a draft behind an owner opt-in, always labelled and always reversible; it never silently authors or alters a figure on a document already issued.
The product states a price or a limit only when it enforces it, and names the unknown where the truth is unknown.
A proposed change is checked against the running code and the real data before it is built; when a premise fails inspection it is refuted in writing, and a defect is fixed at its root cause.
Every deliberate choice and every material action is recorded - who did what, in which workspace, to which resource, with what result, and when.
Internal reasoning, mock data and secrets stay off the customer's surface and out of the repository.

### Corrections, history and never hostage

When an account stops paying or reaches a limit, the workspace goes read-only: reading, exports, switching and deleting still work.
Nothing already queued is thrown away; it stays queued and resumes on upgrade.
A sent invoice can be corrected in place at the same link, and the superseded version is kept, so the record is versioned rather than silently rewritten; a copy a buyer already saved may differ from the live link, and the version trail is what reconciles the two.
Drafts and canceled invoices may be removed outright; an issued record leaves a versioned trail, not a silent gap.
Financial history is preserved even when a whole integration is removed.

### Tenant-safe by construction

The browser never authorises, never trusts an ownership claim from the client, and never receives a secret.
Identity comes from the verified session; workspace membership and role are checked on the server; one workspace's data is invisible to every other.
Issuing invoices, changing numbering and delivering them to a customer stay behind a role, and the wider team roles are a paid capability.
Server-only powers - service role, webhooks, scheduled jobs - are justified, logged, and never exposed to the client.
Every table a feature touches carries a policy keyed to the same tenant identity the application uses.

### Nigerian-first, accountant-ready

VAT, WHT, TIN, invoice numbering and e-invoicing are first-class, not retrofitted.
NGN is the home currency and the lens every report reconciles through, even when an invoice is issued abroad.
Money and tax print the way a Nigerian accountant and a Nigerian tax office expect to read them.
A real NRS provider integration is the destination; it may run behind an experimental flag before the provider's process is fully confirmed, only while every result is labelled experimental and cannot be mistaken for clearance.
Records leave in the shapes the accountant already uses, and customer-facing pages are safe to hand to a buyer.

### Cheap by default, and it says so

The product runs inside a free tier and keeps its cost near zero; the free tier is the home until returning paying customers justify more.
Automation that could grow unbounded - reminders, sweeps, recurring drafts - scales with paying usage but keeps a hard ceiling derived from the platform's limits, and pauses rather than exhausts a runtime.
Pricing may have more than one tier, and every tier gates a real capability difference - delivery and team roles are the premium ones - never a rename of the same product.
A limit is stated plainly where the user meets it, with the reason.
Reaching for a billed dependency is a stop-and-ask decision, never a silent one.

### Scope

Invoicly follows a customer from first contact to a paid invoice, with the invoice and its trail at the centre.
It is not an ERP, a warehouse, a procurement, a manufacturing, a supply-chain, an HR or a payroll system, and it is not a debt-collection service.
It is not an accounting general ledger or a bank; it exports what an accountant needs and shows a payment reference, but it keeps no double-entry books, imports no statements, and connects to no bank.
It does not present a result as NRS or MBS cleared before a confirmed provider is live.
This repository holds itself to its own standard: tests run on mocks, secrets never enter a commit, and the record of a decision is kept where the next reader will find it.

A change aligns when it serves a real Nigerian customer relationship from contact to payment, keeps one authority for money, labels what is unreal, gates paid capability honestly, stays inside the free tier or says why it cannot, and leaves a versioned trail.
A change should be resisted when it expands into a neighbouring system such as accounting books or banking, fakes or overstates a capability, moves money authority, exposes a tenant or a secret, erases a version of the record, or pays for runtime without an explicit decision.
