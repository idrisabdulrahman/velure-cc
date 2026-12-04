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
