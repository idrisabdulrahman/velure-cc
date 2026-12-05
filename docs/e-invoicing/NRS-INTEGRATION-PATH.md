# NRS e-invoicing: the real integration path

Status: research note, 2026-12-05. Source: the official NRS/MBS developer portal
(`community.nrsmbs.com`, Help Center and System Integrator Guide), read
2026-12-05. This is the path to stop mocking; it does not claim any credential or
accreditation Invoicly does not yet hold.

## Why this exists

D5 was open: which NRS provider and process, and how WHT maps. The author's
2026-12-05 answer: **we can no longer ship a mock as if it were real** — the real
integration is the destination now. This note records how the real path actually
works, so M7 is planned against the regulator's own process, not an invented one.

## The two roles

The NRS system separates the software from the transmission:

- **System Integrator (SI)** — the software that maps a business's data to the
  NRS invoice format (UBL), authenticates the invoice origin, applies the
  **CSID** (cryptographic stamp) and registers taxpayer devices for certificates.
  This is the role Invoicly's code would play.
- **Access Point Provider (APP)** — the licensed party that validates and
  **transmits** invoices to NRS over TLS + OAuth 2.0 and manages the NRS
  authentication seal. A taxpayer selects an APP during enablement (the default
  is MBS) and can change it later.

An SI alone does not reach NRS; it works through an APP. So Invoicly either
becomes/stays an SI that connects to a chosen APP's API, or partners with a
licensed APP.

## The onboarding steps NRS documents

1. Sign in at `firs.gov.ng/login` (TaxPro Max credentials) or
   `einvoice.firs.gov.ng`; click **"Enable Me for e-Invoicing"**.
2. Complete the enablement form and accept the Data Privacy & Protection Policy.
3. Under **Manage Access Point Provider**, select and configure the APP and its
   permissions.
4. Confirm by email; then **create cryptographic keys** and **register the
   device** for the NRS digital certificate (the CSID material).

Requirements: an active TaxPro Max account, a valid/updated TIN, and a chosen SI
and APP.

## To become a provider

The portal footer links **Register as Service Provider** at `mbs.gov.ng`. That is
where SI/APP accreditation is pursued.

## Developer sandbox

`community.nrsmbs.com` carries the API documentation (authentication, invoice
schema, QR/EMVCo2, encryption/digital signing), a knowledge base, a support
ticket queue and a community forum. Sandbox API access and a
sandbox→production switch are part of that flow.

## What Invoicly must actually do (M7)

1. **Choose the route** (author decision):
   - **(a) SI + APP partner** — integrate with a licensed APP's documented API;
     the taxpayer selects that APP during enablement. Fastest to a real call.
   - **(b) Become an accredited SI** — register at `mbs.gov.ng`, complete
     accreditation, then connect to an APP. Longer, more control.
2. **Get credentials** — a sandbox API key/OAuth client from the chosen APP or
   the NRS developer portal. Nothing real can be sent without this.
3. **Build the real adapter** against the documented model: UBL payload from the
   stored snapshot, OAuth 2.0 + TLS, CSID signing with the taxpayer's keys,
   IRN/QR (EMVCo2), submission and status reconciliation. No mock result may
   render as clearance.
4. **Answer the provider questions** in `docs/EINVOICE-GAP-ANALYSIS.md` §9,
   including **Q-H** (does the NRS e-invoice carry gross + separate withholding,
   or a single net payable?).
5. **Prove it** — submit a sandbox invoice end to end and record the actual
   request/response, then request the production switch.

Until credentials exist, the honest state is: the adapter can be written against
the documented contract, but a real submission is **unverified** and must be
labelled as such. That is the one place a "mock" may still appear — clearly
labelled, never as an NRS result.

## Etranzact — verified from their live docs and sandbox (2026-12-05)

Docs: `developers.etranzactng.com` → "NRS E-Invoicing Service". Sandbox base:
`https://firseinvoicedemo.etranzactng.com`. The sandbox is live and returns
`401 "Missing required headers: x-api-key or x-api-signature or x-api-timestamp"`
without auth (probed 2026-12-05, unauthenticated).

### Authentication (every call)

- `X-API-Key` — the client application id.
- `X-API-Signature` — HMAC-SHA256 over (request body + timestamp) with the
  client **secret**.
- `X-API-Timestamp` — ISO-20022 timestamp, ±5 minutes, replay protection.

### Endpoints

- **System Integrator (3):** `POST /api/v3/si/generate-irn`,
  `POST /api/v3/si/generate-qr-code`, `POST /api/v3/si/validate-invoice`
  (optional).
- **Access Point Provider (8):** `POST /api/v3/app/invoice/validate-irn`,
  `sign-invoice` (validate → sign → report), `transmit-invoice`,
  `confirm-invoice` (optional), `update-invoice`, `validate-sign-invoice-v3`,
  `POST /api/v3/resource/verify-tin`, plus a webhook configuration.
- **Invoice resources (11 GETs):** `resource/currencies`, `invoice-types`,
  `invoice-quantity`, `countries`, `lgas`, `states`, `payment-means`,
  `product-codes`, `service-codes`, `tax-categories` (includes `STANDARD_VAT`,
  `ZERO_VAT`, …), `vat-exemptions`.

### Generate IRN

Request: `invoice_number`, `service_id` (NRS-assigned), `issuance_date`
(`YYYYMMDD`), `business_id` (issued when the business registers on the
e-invoicing platform). Response: the IRN.

### Invoice payload (UBL) — the mapping Invoicly must produce

Top-level required: `business_id`, `irn`, `issue_date`, `invoice_type_code`,
`invoice_kind` (`B2C | B2B | B2G`), `payment_status`
(`PENDING | PAID | REJECTED`), `document_currency_code`, `tax_currency_code`,
`accounting_supplier_party`.

Also modelled: `accounting_customer_party` and `ship_party` /
`tax_representative_party`, each with `party_name`, `tin`, `email`, `telephone`,
`business_description` and a **structured** `postal_address { street_name,
city_name, lga, state, postal_zone, country }`; `actual_delivery_date`;
`payment_means[] { payment_means_code, payment_due_date }`;
`payment_terms_note`; `allowance_charge[] { charge_indicator, amount }`;
`tax_total[] { tax_amount, tax_subtotal[] { taxable_amount, tax_amount,
tax_category { id, percent }, tax_category_percent } }`;
`legal_monetary_total { line_extension_amount, tax_exclusive_amount,
tax_inclusive_amount, payable_amount }`; and `invoice_line[] { item { name,
description, sellers_item_identification }, price { price_amount, base_quantity,
price_unit }, hsn_code, product_category, discount_rate, discount_amount,
fee_rate, fee_amount, invoiced_quantity, line_extension_amount }`.

Note the structured postal address is exactly the gap
`docs/EINVOICE-GAP-ANALYSIS.md` already flagged as Invoicly's largest, and
`hsn_code` / `product_category` / `price_unit` are fields Invoicly does not
model today.

### Webhook (client side)

The client exposes `{client_base_url}/api/v3/invoice/webhook` and validates the
APP's `X-API-Key`, `X-Signature` (HMAC-SHA256 of payload + timestamp) and
`X-Timestamp`; it must return `{"status":200,"message":"ACKNOWLEDGED"}`. Failures
retry with exponential backoff; processed event ids must be stored.

### What Invoicly must obtain from Etranzact

1. A sandbox `X-API-Key` and client **secret**.
2. How `business_id` and `service_id` are provisioned per taxpayer, and whether
   Etranzact runs the NRS onboarding/device registration.
3. The production base URL, production credentials and the go-live process.
4. Written answers to `docs/EINVOICE-GAP-ANALYSIS.md` §9, including **Q-H**
   (does the payload carry gross + separate withholding, or a single net
   payable?).

## Official register, standards and the accreditation route — 2026-12-05

- **Official register (authoritative, live):**
  `mbs.gov.ng/service-providers-directory` — read 2026-12-05, it lists **91
  accredited providers** with each one's type (`System Integrator`,
  `Access Point Provider`, or `SI & APP`) and website. This supersedes the
  secondary names in `docs/EINVOICE-GAP-ANALYSIS.md` §8.
- **Standards:** MBS is built on **OpenPEPPOL**, adopts **PEPPOL PINT**
  specifications and **ISO/IEC 6523** participant identifiers. International
  interoperability is therefore native to the model, not a later add-on.
- **To become a provider:** `mbs.gov.ng/pre-assessment` — a readiness
  assessment (33 questions in the SI track) that starts the accreditation
  process; provider registration is not a taxpayer action.
- Submission channels (`mbs.gov.ng/contact`): ask a support question, report a
  bug/compliance issue, change request, register as a service provider, or
  `support@mbs.gov.ng`. The community ticket form
  (`community.nrsmbs.com/tickets/new`) requires an **MBS account**
  (email + password, created via `mbs.gov.ng`).

## The free path (no Etranzact, no paid provider) — 2026-12-05

Etranzact is **optional**. The regulator's own portal documents a free route:

- NRS/MBS is the **Merchant Buyer Solution**; **"MBS registration is only for
  Service Providers (SI and APP). Taxpayers do not register on MBS directly —
  they interact with the system through their chosen Service Provider."**
  (`/kb/what-is-mbs-e-invoicing`). Service-provider registration is at
  `mbs.gov.ng` (free).
- A taxpayer may select the **default MBS APP** during enablement
  (`/kb/selecting-app`; the portal footer references
  "Production on Default APP Provider (MBS)"), so no commercial APP is
  required.
- Sandbox and production credentials are **separate** and are requested through
  the portal (`/kb/faqs`; `community.nrsmbs.com/tickets/new`).

**Therefore the free path is:** register Invoicly as an **SI** at `mbs.gov.ng`,
onboard each customer at `einvoice.firs.gov.ng` with the **default MBS APP**,
and request sandbox→production API credentials via the portal. NRS's own API
uses **OAuth 2.0 + TLS** (`/kb/api-authentication`); each APP exposes its own
scheme on top (Etranzact uses API key + HMAC).

## Keep the core neutral (this is why international is not a problem)

The portal states the purpose explicitly includes **cross-border trade**, and the
standard is **UBL 2.1** — an international standard (EN 16931 / Peppol family).
Most "unmodeled" fields are international, not Nigerian:

| Field | What it really is | Where it belongs |
| --- | --- | --- |
| `hsn_code` | **Harmonized System** goods classification — used worldwide | Product catalog (optional on a line) |
| `price_unit` | **Unit of measure** (UN/ECE Rec 20) | Product catalog |
| `payment_means_code` | **UN/ECE 4461** payment-means code | Payment settings |
| `invoice_type_code` | EN 16931 / UBL codes (380 invoice, 381 credit, 383 debit, 384 corrected) | Mapped by the adapter from Invoicly's document type |
| `postal_address { street_name, city_name, region/state, sub_region/LGA, postal_zone, country }` | Structured address — universal, with an optional Nigerian sub-level | Client + workspace profile |
| `tax_category.id` | Jurisdiction tax code (`STANDARD_VAT`, `ZERO_VAT`, …) | Adapter config |
| `service_id`, `business_id`, `irn`, CSID keys | Per-taxpayer NRS credentials/state | Adapter state only |

**Design rule:** Invoicly's core stays jurisdiction-neutral; a **provider
adapter** maps core → UBL → a given provider. Nigeria is the first adapter; a
future Peppol or other-country adapter is a second mapping, not a rewrite. Only
`tax_category.id`, `service_id`/`business_id` and the signing keys are truly
Nigeria-specific, and they never enter the core model.

**What this means for the fields we did not model:** add them as **generic,
optional** fields — a structured address on the client/seller (LGA optional), and
`hsn_code` / `unit_of_measure` / `category` on the product — rather than as
Nigeria-only columns. Products already exist in Invoicly; the additions are
small, and they serve an international adapter too.
