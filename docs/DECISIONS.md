# Invoicly decisions ledger

Future agents read this before asking again. One entry per decision: date,
question, answer, task ID. Append-only.

---

## Open questions (awaiting the user)

These block work that depends on the answer. Unattended runs must stop here.

| ID | Question | Why it blocks | Default if forced |
| --- | --- | --- | --- |
| Q-D | **Target segment (T12).** Small businesses only, or also medium taxpayers already inside the mandate? | Drives positioning copy and whether a mock can ever serve the segment. | Small businesses. |
| Q-F | **Real users / pilots (T7/T13).** Are there any real pilot users today? | Ground-truth table honesty. Evidence says effectively none (§7 of the audit). | Report "no known paying users; data is test fixtures". |
| Q-H | **WHT / payable (T6/review).** Does the NRS e-invoice carry a gross amount plus a separate withholding amount, or a single net payable? | The app stores `withholdingTotal` and a net payable; whether that maps to the NRS/UBL document is UNKNOWN. Needs a provider/NRS confirmation. | Ask the provider question list (§9 of the gap analysis); do not guess. |

### Resolved

| ID | Answer | Date |
| --- | --- | --- |
| Q-A | Fresh `development` branch from `main` (`d7d8f07`); leave `V2` untouched for now. | 2026-10-29 |
| Q-B | Use `docs/AUDIT-2026-10.md` as the source-of-truth ground-truth table (the walkthrough document is not in the repo). | 2026-10-29 |
| Priority | Execute the audit's recommended priority order (T3 → T2 → T5 → T1 → T4 → Phase 2+), not a single first fix. | 2026-10-29 |
| Q-C | **Closed source.** Rewrite the Midday-derived files as clean-room originals and remove every "midday" name/path. UI and behavior must stay identical. No commercial licence. | 2026-10-29 |
| Q-E | **Supabase `pg_cron` + `pg_net`** calls the secret scheduler endpoint. No separate Worker. | 2026-10-29 |
| Q-G | **Discounts:** support invoice-level *before tax*, invoice-level *after tax*, and line-level, **mutually exclusive per invoice**. Before-tax reduces the taxable base proportionally (VAT on the discounted amount). A legacy discount with no stored mode defaults to **after tax**, preserving the totals the renderer already displayed. | 2026-10-30 |
| Q-I | **Reconciliation (T9):** keep manual + per-invoice Paystack virtual accounts as they are — **no new code now** — and separately investigate the "customers pay into the workspace's own bank account" case. Payment mix in practice: **mixed**. Follow-up raised as Q-J. | 2026-10-30 |
| Q-J | **Own-account reconciliation (T9/D):** ship the **payment reference = invoice number** (done), then **stop** — no statement import and no bank connection now. Customers do **not** currently put the invoice number in the narration, but the user is **willing to ask them to**. Statement import and any Nigerian aggregator remain deferred; a bank connection still needs product-strategy approval (`AGENTS.md` §3). | 2026-10-30 |

---

## Logged decisions

### 2026-10-29 — Task T0 (Phase 0 audit)

- **Decision:** Work on a new local branch `development` cut from `main`
  (`d7d8f07`); do not rename or force-push `V2` until Q-A is answered.
  Rationale: `V2` is an ancestor of `main` (exactly one commit behind), so a
  verbatim rename would drop the latest Paystack hardening commit. Creating a
  fresh branch is reversible and preserves both existing branches.
- **Decision:** Preserve the uncommitted `.gitignore` edits found on checkout
  (`prompts/`, `design/`, `docs/internal/`, `.claude/`, `.opencode/`,
  `.worktrees/` un-ignored). This is user work-in-progress; the prior handoff
  note said the file was to be left alone, but it is now modified on disk.
  Nothing here reverts it.
- **Decision:** Produced `docs/AUDIT-2026-10.md` (read-only verdicts for all
  seven critique claims) plus this ledger. No product behavior, schema,
  numbering, audit-log, or customer-facing document was changed.
- **Baseline checks:** `pnpm test` → 754 passed / 86 skipped (unchanged).

### 2026-10-29 — Task T2 (render-path guard tests)

- **Finding:** The mock IRN/QR is already prefixed (`MOCK-IRN-`,
  `MOCK-SANDBOX|NOT-NRS-CLEARED|`) and the PDF stamps it
  ("MOCK SANDBOX — NOT NRS CLEARED"). The specific risk in the critique is
  refuted.
- **Decision:** Do **not** strip the public `fiscalization` projection from
  `mapPublicInvoice`. The projection is a deliberate WP16 decision and is
  pinned by `src/server/data/invoices.test.ts:76-150`; the public page never
  renders it. Reversing it would be a silent reversal of an earlier decision.
- **Action:** Added render-path guard tests instead:
  `src/features/invoices/public-invoice-render.test.tsx` (public HTML page
  renders no mock artifact) and
  `src/server/invoice-mailer.mock-artifacts.test.ts` (email body renders no
  mock artifact, still attaches the stamped PDF). 3 tests, all passing.

### 2026-10-29 — Task T5 (labels align with ground truth)

- **Decision:** Add explicit status labels; do not change any pricing number
  (that is T11, user-gated).
- **Action:**
  - `src/routes/settings.recurring.tsx` — warn callout "Status: not automated
    yet"; disabled the "Run due scan" button (generation was never built; it
    always threw).
  - `src/routes/settings.collections.tsx` — info callout "Status: manual runs."
  - `src/routes/settings.index.tsx` — note under the "Free Plan" pill: no plan
    is enforced or billed.
  - `src/routes/pricing.tsx` — marked the two unbuilt Growth features
    ("Automatic payment reminders (manual runs today)", "QuickBooks and Xero
    connection points (coming soon)") and added a note that no plan is billed
    and limits are not enforced.
  - `docs/AUDIT-2026-10.md` — added the investor/customer one-line status table
    (reminders manual, recurring not implemented, reconciliation unwired) and
    the honest usage line (5 users, zero known paying customers, data is test
    fixtures).

### 2026-10-29 — Task T3 (licence review)

- **Finding:** Midday is AGPL-3.0, and its README (`80-87`) frames AGPL as
  **non-commercial** with a paid commercial licence at `engineer@midday.ai`.
  Invoicly ships 28 derived files under `src/lib/midday-invoice/**` plus
  `src/shims/midday-utils/format.ts` and `src/features/invoices/midday-adapter.ts`,
  with no `LICENSE`/`NOTICE`.
- **Action:** Wrote `docs/LICENSE-REVIEW.md` (plain-language obligations and
  four options). **No code or licence file changed.** Awaiting Q-C; then add a
  `NOTICE` (required either way) and pick comply / rewrite / buy a commercial
  licence.
- **2026-10-29 — Q-C answered: closed source + rewrite.** Removed every
  "midday" name/path from the codebase while keeping UI/behaviour identical:
  `src/lib/midday-invoice/**` → `src/lib/invoice-document/**`,
  `src/shims/midday-utils` → `src/shims/invoice-utils`,
  `midday-adapter.ts` → `invoice-document-adapter.ts` (`toMiddayInvoice` →
  `toInvoiceDocument`), removed unused `@midday/*` tsconfig aliases, and
  scrubbed remaining strings in comments/tests/sample links. `pnpm test` 757
  passed / 86 skipped (unchanged), typecheck clean, check exit 0. Residual risk
  recorded in `docs/LICENSE-REVIEW.md` §6: de-branding is not a legal
  clean-room; an independent reimplementation or a written opinion is still
  advised.

### 2026-10-29 — Task T1 (scheduler tick, reminder sweep, recurring drafts)

- **Decision (design, pending user enablement):** Automatic reminder **email
  sending** is off by default. The scheduled sweep always scans and queues, but
  `sendQueuedEmails` only runs inside the tick when
  `SCHEDULER_REMINDER_SEND_ENABLED === "true"`. Sending customer email is
  irreversible; enabling it needs the user's explicit approval (recorded here
  when given).
- **Decision:** Recurring generation creates **drafts only**. A
  `recurring_invoice_schedules` row stores a customer *name* but no customer
  id/email, and leaving Draft requires a linked customer (B2 gate), so
  `auto_send` cannot be honoured. The UI says a draft is created and the
  operator completes/ sends it in the normal flow. Honouring `auto_send` needs a
  schema + UI product decision.
- **Decision:** One scheduler entry point (`POST /api/cron/tick`) with a job
  registry and per-job `job_runs` bookkeeping, instead of five separate cron
  entries. Each job is individually idempotent, so a retried tick is safe.
- **Decision:** No global scheduler-health endpoint/UI function; the Settings
  pages read `reminder_runs` / `recurring_invoice_runs` through the user-scoped
  RLS client, which is the real "last run" surface.
- **Decision (superseded below):** The `pg_cron`/`pg_net` migration was written
  but not applied at first; applying it and creating the Vault secrets are
  operator actions that need the user's go-ahead. The reminder-events partial
  unique index was checked against live data first: 0 duplicate
  `(invoice_id, stage, channel)` keys with `status <> 'failed'` (the table had 0
  rows anyway).
- **Fix found on the way:** `currentRule` in `src/server/data/reminders.ts` read
  `reminder_rules` with no owner filter. That is safe under the user-scoped RLS
  client but wrong for the service-role sweep (it would apply one owner's rule
  to every workspace). It now filters by `owner_id`, and the coverage guard
  reclassifies `getReminderSettings`/`saveReminderSettings` as `app-scoped`.
- **Checks:** `pnpm test` → 787 passed / 86 skipped (baseline 757; +30 new
  tests); `pnpm typecheck` clean; `pnpm check` exit 0 (359 pre-existing
  warnings).

### 2026-10-29 — Operator answers (T1 go-live, applied via MCP)

- **Q:** Apply the scheduler migration to the live project and create the Vault
  secrets? **Answer:** yes — "apply the migration and set vault secrets use the
  supabase MCP." **Applied:** `supabase/migrations/20261029000000_scheduler_pg_cron.sql`
  applied to project `kbexydkmmfabfutgkbxn` (`apply_migration`). Result:
  `pg_cron` 1.6.4 and `pg_net` 0.20.4 enabled, `public.invoke_scheduler_tick()`
  created, `reminder_events_invoice_stage_channel_unique` created, and the
  `invoicly-scheduler-tick` job scheduled (`*/10 * * * *`, active).
- **Vault:** `invoicly_scheduler_url` =
  the scheduler tick endpoint (set 2026-10-29 to a `*.pages.dev` host; the
  canonical host is now `https://invoicly.cv`, so rotate this Vault value to
  `https://invoicly.cv/api/cron/tick` when convenient);
  `invoicly_scheduler_secret` =
  a fresh 32-byte random hex generated **inside** Postgres
  (`extensions.gen_random_bytes`), so its value is not recorded here. Retrieve
  with `select decrypted_secret from vault.decrypted_secrets where
  name = 'invoicly_scheduler_secret';` (service role/postgres only).
- **Q:** Enable automatic reminder email sending? **Answer:** yes — enable it.
  This is a customer-facing, irreversible action the user explicitly approved.
  It only takes effect once the app env var `SCHEDULER_REMINDER_SEND_ENABLED`
  is `true` **and** the T1 code is deployed; the tick still must reach a running
  app with a matching `INVOICE_SCHEDULER_SECRET`.
- **Outstanding operator step:** T1 must still be **deployed to production**.
  The live site returns **404** for `POST /api/cron/tick` (checked 2026-10-29)
  because `development` is not deployed, so every cron tick is a harmless 404
  until then. A redeploy is also required for the env-var change to take effect.
- **Env vars set via the Cloudflare API (safe):** Pages project `invoicly`
  (account `699cc6ec07aa29df7034163270b23f87`) now has
  `INVOICE_SCHEDULER_SECRET` = the Vault secret value (`secret_text`) and
  `SCHEDULER_REMINDER_SEND_ENABLED=true` (`plain_text`). Before writing, the
  merge behaviour was proven on a throwaway Pages project: a partial
  `PATCH /projects/{name}` upserts `env_vars` and leaves unmentioned vars
  untouched, so the 17 pre-existing secrets (`SUPABASE_SERVICE_ROLE_KEY`,
  `DATABASE_URL`, `BETTER_AUTH_SECRET`, …) were preserved — re-read after the
  write to confirm all are still present. The scheduler secret value was read
  from Vault only to be written and was never printed to the session.
- **Decision (superseded):** The initial plan was to avoid the Pages API because
  `secret_text` values cannot be read back. The throwaway-project probe removed
  that uncertainty, so the API was used.

### 2026-10-29 — Task T4 (tenancy-doc / RLS drift check)

- **Finding — no live RLS drift.** Read-only inspection of project
  `kbexydkmmfabfutgkbxn`: all 33 `public` tables have RLS enabled; five
  server-only tables (`einvoice_provider_credentials`,
  `integration_connections`, `integration_webhooks`,
  `invoice_number_sequences`, `public_rate_limit_windows`) are RLS-on with no
  policy (deny-all to browser roles); `job_runs` has an explicit deny-all policy
  (`job_runs_server_only`); no `*_pending_verified_identity` placeholder policy
  remains; the recurring tables use `workspace_member` predicates and the
  reminder/collection tables use `owner_id = app.current_user_id()`.
- **Finding — documentation drift.** `docs/e-invoicing/tenant-isolation.md`
  still listed `getReminderSettings`/`saveReminderSettings` as `rls-only`. T1's
  `currentRule` now filters `.eq("owner_id", userId)`
  (`src/server/data/reminders.ts:256-266`) and the coverage guard classifies
  both `app-scoped` (`tenant-isolation-coverage.test.ts:264-265`).
- **Decision:** Fix the doc only. No schema, policy, or app code change — the
  enforcement is already correct. Record the T1 additions (`sendQueuedEmails`,
  `listReminderRuns`, `listRecurringRuns`) as `app-scoped`.
- **Decision:** Do **not** run the A10_LIVE minted-JWT matrix
  (`pnpm test:wp3-tenant-isolation-live`) without explicit approval, because it
  writes fixtures to the linked project. Live policy state was inspected
  directly instead; running the matrix in CI remains the residual gap.
- **Files:** `docs/e-invoicing/tenant-isolation.md`,
  `docs/AUDIT-2026-10.md`, `prompts/t4-rls-drift-2026-10.md`.
- **Checks (as run at commit time):** `pnpm typecheck` clean; `pnpm check`
  exit 0 (unchanged warnings); `pnpm test` 764 passed / 23 failed / 86 skipped.
  The 23 failures are the three local-stack Paystack DB integration suites
  failing with `JWT expired` (the local test stack's service-role JWT expired at
  2026-10-29T19:54:25Z); pre-existing and environmental, not a regression — they
  were fixed immediately after; see the 2026-10-30 entry below.

### 2026-10-30 — Local test-stack JWT expiry (environmental, fixed)

- **Finding.** `.env.test`'s `PAYSTACK_TEST_SERVICE_ROLE_KEY` was a `service_role`
  HS256 JWT minted with a **10-hour** lifetime (`iat` 2026-10-29T10:14:25Z,
  `exp` 2026-10-29T19:54:25Z) against the running local stack
  (`invoicly-einv-qa`, ports 55421/55422). After `exp`, PostgREST rejects it and
  the three DB-backed Paystack suites fail with `JWT expired` (23 tests).
- **Decision — re-mint the token instead of restarting the stack.** The stack
  was started from a project directory that no longer exists anywhere on disk
  (no `config.toml` with `project_id = "invoicly-einv-qa"`), so a faithful
  `supabase stop && supabase start` for that identity/ports is not safely
  reproducible; `supabase stop` would risk taking the stack down with no
  matching config to bring it back. The stack's signing secret is unchanged
  (the CLI default `GOTRUE_JWT_SECRET` observed in the running `auth` container,
  and PostgREST's JWKS is the matching `oct` key), so a fresh token signed with
  that secret is exactly the credential a restart would mint — without risking
  the running stack or its data. Re-minted a `service_role` HS256 token with a
  **10-year** `exp` (iss `supabase`) and wrote it into `.env.test`; the value was
  never printed or committed (`.env.test` is gitignored).
- **Evidence.** PostgREST root (`http://127.0.0.1:55421/rest/v1/`) returns **200**
  with the new key; the three suites pass (**30 tests**); full `pnpm test` is
  **787 passed / 86 skipped**. This also resolves the earlier "known
  environmental failure" note.
- **Follow-up risk.** A future `supabase start` regenerates local keys and will
  break `.env.test` again by design. If the local stack is ever recreated, prefer
  `supabase start` from this repo's own `supabase/config.toml` (`velure-cc`,
  ports 54321/54322) and point `.env.test` at it, rather than reviving the lost
  `invoicly-einv-qa` identity.

### 2026-10-30 — Tasks T6/T7 (e-invoicing gap analysis + provider questions)

- **T6 question:** Which sources should the gap analysis use?
  **Answer:** Public official sources only — the official NRS developer portal
  (`community.nrsmbs.com`) plus a certified provider's public docs (Etranzact).
  No private NITDA/NRS documents supplied; anything not publicly covered is
  marked UNKNOWN in `docs/EINVOICE-GAP-ANALYSIS.md`, never inferred.
- **T7 question:** Has anyone already spoken to an NRS-accredited provider or
  NRS/NITDA? **Answer:** No contact yet.
- **T7 question:** Any constraints to reflect (cost ceiling, preferred provider,
  existing relationships, timeline)? **Answer:** None known yet.
- **Result:** `docs/EINVOICE-GAP-ANALYSIS.md` written (read-only research; no
  code/schema/copy change). Key findings: canonical model derives from the
  app's own snapshot, not the NRS schema (`prompts/einv-wp10.md`); official
  format is UBL 2.1 with SI/APP two-layer roles, OAuth 2.0 + TLS, CSID signing,
  and encrypted IRN QR; the "55 mandatory fields" figure is absent from the repo
  and unconfirmed; the 10-digit TIN is a UI hint with an explicit
  `TODO(tin-checksum)`, and a provider sample shows a **dashed** TIN; the only
  publicly known rejection codes are HTTP statuses (the app's rejection codes
  are invented mock codes). Largest concrete gap: structured postal address
  (street/city/postal_zone/LGA/state/country codes).
- **Not done / next:** obtained no official NITDA guideline, no NRS schema PDF,
  no rejection-code catalogue; nobody contacted a provider. 15 provider/NRS
  questions are handed to the user in §9 of the gap analysis.
- **Q-F status:** unchanged (T7 contact question is separate from whether real
  pilot users exist; Q-F stays open).

### 2026-10-30 — T1 deployed to production (go-live verified)

- **Q:** Deploy T1 to production so the cron ticks stop 404ing?
  **Answer:** yes (the user reviewed and approved deploying T1).
- **Deployment method:** direct upload —
  `pnpm deploy:pages` = `build:pages` + `wrangler pages deploy dist
  --project-name invoicly --branch main --env-file .env`. No git push is
  involved; `development` remains local-only.
- **Result:** deployed revision `709411ca` (historical `*.pages.dev` preview
  URL; the canonical host is now `https://invoicly.cv`). Live checks (read-only):
  `POST /api/cron/tick` → **401** (route now exists; the old build 404'd),
  `GET /` → **200**, `GET /auth` → **200**.
- **First live tick (06:30 UTC) — partial.** `net._http_response` row
  `id=87` recorded `timed_out=true` at pg_net's `timeout_milliseconds := 10000`
  (`Total time: 10001 ms`). `job_runs` recorded only **3 of the 5** jobs
  (`scheduled_invoice_emails` 1308 ms, `einvoice_submissions` 91 ms,
  `paystack_reconcile` 46 ms — all success). `reminder_sweep` covered only
  **10 of 111** active workspaces (`reminder_runs` +10, all at the tick-start
  timestamp) before the worker was killed at the 10 s timeout;
  `recurring_generation` never ran (`recurring_today=0`).
- **Cause (confirmed).** `reminder_sweep` runs sequentially, one
  `runReminderBatch` per active workspace (~0.75–0.9 s each: several Supabase
  round trips per workspace, and `defaultRule.enabled = true` scans every
  invoice). At 111 workspaces that is ~O(111 × 0.9 s) ≫ 10 s.
- **Status:** **open — needs an architecture decision, no fix applied.** The
  tick runs jobs sequentially with a per-job try/catch, so a timed-out process
  simply dies mid-sweep; the remaining workspaces and all later jobs are
  skipped. Options to decide between (pending user): bound the sweep per tick
  with a persisted cursor (resume next tick), raise the pg_net timeout, or fan
  the sweep out. Recorded as the T1 residual defect.
- **Docs:** review corrections and this deploy are mirrored in the Obsidian
  handoff note.

### 2026-10-30 — Review actions on the T6/T7 deliverable (user review)

- **Q (count):** The gap-analyses envelope claim was wrong. **Action:** fixed
  the count to "3 of 17" and the table headers to "Provider-published field"
  (only that which a provider actually publishes), with a source caveat.
- **Q (rejection codes):** Invented codes read like real NRS/provider codes.
  **Action:** every code Invoicly invents is now prefixed `MOCK_`
  (`rejection-guidance.ts`, `provider-adapter.ts`, `einvoice-submissions.ts`);
  the real catalogue is UNKNOWN.
- **Q (accreditation):** Do not build a real adapter until the accreditation
  question (Q4) is answered in writing. **Action:** Q4 moved to the top of §9
  and gates any real adapter.
- **Q (TIN):** Change the 10-digit TIN check from block to warn until NRS
  confirms. **Action:** `tin_format` is now a **warning** in the supplier
  profile, buyer profile, the invoice-save `assertValidTin` boundary, and the
  canonical pre-submission validator; `tin_required` and `tin_placeholder`
  stay blocking. Commit `22c3619`.
- **Q (structured address):** Confirm and fix the flattening first.
  **Action:** the snapshot party and `CanonicalParty` now carry the structured
  components (street/LGA/state + country via jurisdiction) instead of a single
  flattened string; `city`/`postalZone` are still not collected and stay
  absent, and no buyer postal address is invented. Commit `2d2e917`.
- **Q (discount):** blocked submission needs a product decision. **Action:**
  recorded as open question **Q-G**; the current validator block is unchanged.
- **Q (WHT/payable):** put the concern to a provider. **Action:** recorded as
  open question **Q-H** and added to the provider question list.

### 2026-10-30 — Post-review decisions (T1 sweep, TIN placeholder, discount)

- **T1 tick timeout (user decision).** The reminder sweep becomes
  **cursor-bounded**: each tick processes a bounded batch and resumes from a
  persisted cursor on the next tick, and the sweep runs **after** the cheap jobs
  so it can never starve them. Chosen over raising the pg_net timeout or fanning
  the sweep out. Implementation follows in
  `prompts/scheduler-sweep-cursor-2026-10.md`.
- **Placeholder TIN (user decision).** `tin_placeholder` stays **blocking
  everywhere**, including the invoice-save `assertValidTin` boundary. A legacy
  stored placeholder (e.g. `1234567890`) therefore blocks an invoice save until
  the client/workspace profile is corrected. This is the intended behaviour, not
  a regression to work around.
- **Discount (user decision, partial).** The product wants **all three**:
  invoice-level discount *before tax*, invoice-level discount *after tax*, and
  line-level discounts. The repo spec (`docs/e-invoicing/SPEC.md` B3) currently
  documents **line-level only**, and the tax engine
  (`src/features/tax/calculate.ts`) already models a line-level `discountMinor`
  that reduces that line's VAT base — but `calculateInvoiceCompliance` ignores
  discounts entirely, so the stored totals do not reflect the discount the
  renderer can display. **Combination/precedence (whether the modes are
  mutually exclusive or can stack) must be pinned before any money-path code
  changes.** The `discount_semantics_unsupported` block stays until then.

### 2026-10-30 — Discount money path (Q-G resolved)

- **Decision (user).** All three modes exist and are **mutually exclusive per
  invoice**: invoice-level *before tax*, invoice-level *after tax*, and
  line-level. A before-tax discount reduces the taxable base proportionally, so
  VAT is charged on the discounted amount; an after-tax discount leaves VAT
  intact and is subtracted from the total; a line discount reduces that line's
  base before VAT.
- **Default mode (implementation).** A stored discount with no mode resolves to
  `invoice_after_tax`, because that is what the HTML/PDF renderer has always
  displayed (`subtotal + VAT - discount`). Changing the default would silently
  change what a customer is charged, so this is deliberately conservative.
- **Where it lives.** Invoice-level discount + mode stay in `templateSettings`
  (`discount`, `discountMode`); line discounts live on `lineItem.discount`. No
  new required snapshot fields — the compliance snapshot stores the resulting
  gross `subtotal`, mode-adjusted `totalTax`, `grandTotal`, and `netPayable`, so
  stored legacy snapshots stay valid.
- **Validator.** The blanket `discount_semantics_unsupported` block is replaced
  by per-mode arithmetic: `discount_invalid`, `line_discount_invalid`,
  `discount_mode_invalid`, `discount_mode_mismatch`, `discount_total_mismatch`,
  and `discount_exceeds_subtotal`; `gross_total_mismatch` is now mode-aware.
- **Scope (this slice).** Engine, canonical model, pre-submission validator,
  save-path guards, HTML/PDF renderer, and the panel's invoice-level
  before/after selector + discount row. **Per-line discount inputs remain a
  follow-up slice**; the engine and validator already accept line mode.
- **Prompt:** `prompts/discount-money-path-2026-10.md`.
- **Checks:** `pnpm test` → 823 passed / 86 skipped (30 new tests);
  `pnpm typecheck` clean; `pnpm check` exit 0 with 359 pre-existing warnings.

### 2026-10-30 — Task T9 (bank-transfer reconciliation memo)

- **Decision:** Produce the options memo only; write **no code** until the user
  picks an option (T9's own instruction). Output:
  `docs/BANK-RECONCILIATION-OPTIONS.md`.
- **Correction recorded:** T9's premise ("manual plus Paystack only") is only
  half right. Paystack **Pay-with-Transfer already creates a per-invoice
  dedicated virtual account** (`ensurePaystackTransferCharge`,
  `src/server/data/paystack-server.ts:113`) with an 8-hour expiry, a
  deterministic `invoicly-<invoiceId>-<ts>` reference, and webhook + reconcile
  confirmation. Option B is therefore an **extension**, not a new build.
- **Pricing:** taken from `https://paystack.com/pricing` (fetched 2026-10-30).
  Virtual Accounts **1% capped at ₦300**; local transactions 1.5% + ₦100 capped
  at ₦2,000; transfers ₦10/₦25/₦50 by tier. Which class `/charge` with
  `bank_transfer` falls under is **UNKNOWN** — confirm with Paystack.
- **Open question Q-I** (added above): the user's choice and their real payment
  mix / statement format.
- **No code, schema, route, or migration touched.**
- **Checks:** `pnpm test` → 823 passed / 86 skipped (unchanged);
  `pnpm typecheck` clean; `pnpm check` exit 0 with 359 pre-existing warnings.

### 2026-10-30 — T9 answer + own-bank-account addendum (Q-I resolved, Q-J opened)

- **User answer (Q-I):** keep manual recording + per-invoice Paystack virtual
  accounts as they are; **no new reconciliation code now** (option 1 of the
  memo). Payment mix in practice: **mixed**.
- **User follow-up (new Q-J):** what if the workspace wants customers to pay
  into its **own** bank account rather than the generated virtual account — how
  would Invoicly verify that, or should it copy Midday and connect the bank to
  check automatically?
- **Research (no code):** `docs/BANK-RECONCILIATION-OPTIONS.md` §9. Midday's
  bank connection is real but **US/EU only** — its providers are plaid, teller,
  gocardless, enablebanking (`midday-main/apps/engine/src/providers/index.ts`),
  none of which covers Nigerian banks. Its matching engine is ~2,600 lines
  (`packages/db/src/utils/transaction-matching.ts`,
  `packages/db/src/queries/transaction-matching.ts`) and is **rejected for v1**;
  only the explicit `auto_matched | high_confidence | suggested` tier idea is
  adapted. Its `bank_connections` **stores the provider access token in the row**
  (`packages/db/src/schema.ts:1068`) — flagged as a defect Invoicly must **not**
  copy. `AGENTS.md` §3 requires product-strategy approval before any banking
  domain work, so nothing is built.
- **Recommended sequencing:** (1) put the **invoice number as a payment
  reference** into every invoice's instructions and the public payer page — no
  new provider needed and it helps A/C/D equally; (2) decide statement import for
  the workspace's own account; (3) only then evaluate **one** Nigerian
  aggregator, with approval.
- **Skill gap recorded (required by `AGENTS.md` §7):** `plaid-fintech` and
  `bank-sync` are **not installed** anywhere under `/home/asys` (only
  `plaid-fintech` is listed in `CATALOG.md:798`); no substitute was loaded.
- **Prompt:** `prompts/t9d-own-bank-account-reconciliation-2026-10.md`.
- **No code, schema, route, or migration touched.**
- **Checks:** `pnpm test` → 823 passed / 86 skipped (unchanged);
  `pnpm typecheck` clean; `pnpm check` exit 0 with 359 pre-existing warnings.

### 2026-10-30 — Payment reference = invoice number (T9/D step 1, first code)

- **User answer:** "proceed with recommendation" — implement step 1 of
  `docs/BANK-RECONCILIATION-OPTIONS.md` §9.5.
- **What shipped:** the invoice number is printed as a **payment reference** in
  the invoice payment instructions, so it reaches the payer on the public payer
  page and in the emailed/PDF invoice. One shared pure helper
  (`src/lib/invoice-document/payment-reference.ts`,
  `getInvoicePaymentReference`) decides whether and what to show, and **both**
  renderers call it: `templates/html/index.tsx` and `templates/pdf/index.tsx`
  (new `PaymentReference` component). No schema, migration, stored field,
  numbering, or issued-invoice behaviour changed; existing invoices inherit the
  reference because the invoice number is already stored.
- **Hidden once settled:** no reference is printed for `paid` or `canceled`
  invoices, matching the states the payer flow already treats as closed. Shown
  for `draft`, `unpaid`, `partially-paid`, `overdue`, and for an invoice with
  no invoice number it is simply omitted.
- **Deliberate wording reuse:** the app already has a recorded-payment
  `paymentReference` field (`src/features/invoices/types.ts:140`; the "Payment
  reference" input in `invoice-details-sheet.tsx:2053`). Printing the same words
  is intentional — the payer quotes the invoice number and the user records that
  same reference when reconciling.
- **Deliberately not done (minimal change, AGENTS.md §9):** the label is the
  constant `"Payment reference"`, not a new `Template`/settings field. There is
  no UI to change it, so a configurable field would be dead configuration.
- **Prompt:** `prompts/payment-reference-2026-10.md`.
- **Checks (2026-10-30):** `pnpm test` → **835 passed / 86 skipped** (12 new
  tests: 6 helper, 3 public-HTML render, 3 PDF render); `pnpm typecheck` clean;
  `pnpm check` exit 0 with 359 pre-existing warnings.
- **User follow-up answer (Q-J resolved 2026-10-30):** stop after the payment
  reference — do **not** build statement import or a bank connection now; deploy
  `development` and move to the next task. Customers do **not** currently put the
  invoice number in the narration, but the user is **willing to ask them to**,
  which is exactly what the printed reference enables. Deploying `development`
  now takes effect for the discount slice (`f98b165`), the T1 sweep fix
  (`0081444`), and this slice.

### 2026-10-30 — Reminder sweep bounded under the free-tier tick ceilings

- **Live defect found after the T1 deploy:** `job_runs` had **zero**
  `reminder_sweep` rows, so the sweep's resume cursor never persisted and it
  re-swept the *same* first ~9–11 of **111** active workspaces every tick; the
  rest were never swept. The `reminder_runs` ledger showed identical owner ids
  across the 08:45 and 08:50 ticks.
- **Root cause (verified):** **Cloudflare Pages Functions' free-plan cap of 50
  external subrequests per invocation** (paid is 10,000). A captured tick made
  **49** Supabase requests; the 50th — the `reminder_sweep` bookkeeping insert
  that carries `nextCursor` — was dropped. A direct probe with the identical
  payload + service-role key inserted fine, ruling out permissions/schema/data.
  Secondary: the 08:50 tick also **timed out** (`net._http_response` id 104);
  the pg_net timeout is exactly `10000` ms and the tick ran ~8.5–10 s.
- **User answer 2026-10-30:** fix by **bounding the sweep to fit** both ceilings
  (over giving the sweep its own cron invocation or upgrading Cloudflare to
  Paid).
- **What shipped:** `REMINDER_SWEEP_DEFAULT_BATCH_SIZE` 50 → **8** and
  `REMINDER_SWEEP_DEFAULT_BUDGET_MS` 7000 → **5000** (`src/server/reminder-sweep.ts`),
  with the arithmetic documented in-code (8 × 4 + ~10 ≈ 42 subrequests; 5 s + ~2 s
  ≈ 7 s). Added `src/server/error-message.ts` (`formatErrorMessage`) so a
  supabase-js plain-object PostgREST error is serialized instead of logging
  `[object Object]`; the three private copies (`scheduler.ts`,
  `reminder-sweep.ts`, `recurring-generation.ts`) now share it.
- **Consequence accepted:** ~8 workspaces/tick → a full 111-workspace pass takes
  ~2–3 h at a 10-minute cadence (fine for daily-cadence reminders). A future
  slice could cut the ~4 subrequests/workspace (pass `workspace_id` from the
  `active_workspaces` page instead of re-resolving it; bulk-insert
  `reminder_runs`) to raise coverage, or move to Paid.
- **Not changed:** no schema/migration/route; outbound email stays behind
  `SCHEDULER_REMINDER_SEND_ENABLED`.
- **Prompt:** `prompts/reminder-sweep-subrequest-cap-2026-10.md`.
- **Checks (2026-10-30):** `pnpm test` → **844 passed / 86 skipped** (9 new
  tests); `pnpm typecheck` clean; `pnpm check` exit 0 with 359 pre-existing
  warnings.
- **Follow-up decision (2026-10-30):** automatic reminder sending stays **OFF**.
  The `reminder_events` queue is **empty** and nothing is eligible to send (0 of
  62 invoices have `lifecycle.sentAt`; 47 are still drafts, 0 custom rules).
  Enabling `SCHEDULER_REMINDER_SEND_ENABLED` today would email zero people, but
  the data contains real-looking buyer addresses
  (`idrisabdulrahman114@gmail.com`, `noicepikachu@gmail.com`,
  `roxxam01@gmail.com`, …), so turning it on would **arm** outbound email for the
  next delivered invoice. User chose to keep it off and enable it deliberately
  when real invoices are being issued.

### 2026-10-30 — T8 WhatsApp share (premise refuted, extended to all surfaces)

- **Question the decision:** T8 asks why delivery was "limited to email plus a
  copyable public link" and whether WhatsApp was considered, rejected, or just
  not reached.
- **Answer from the code/history:** the premise is **refuted**. A WhatsApp
  click-to-chat share (`https://wa.me/?text=...`), Telegram share and the native
  share sheet **already existed** in
  `src/features/invoices/components/invoice-details-sheet.tsx:135-148` /
  `:1956-2035`, added in `9ca64b0`. No rejection is recorded in git, the
  decision ledger or the handoff — WhatsApp was simply built before the
  critique.
- **User answer 2026-10-30:** "1 & 2" — extend the **post-create success card**
  and add a share action to the **public invoice page** as well.
- **What shipped:** new pure `src/features/invoices/share-links.ts`
  (`buildInvoiceShareLinks`) is now the only place the public URL, prefilled
  body, WhatsApp and Telegram hrefs are built. The details sheet delegates to
  it (hrefs byte-identical); the post-create card gains Telegram/WhatsApp/native
  share; the `/i/:token` floating bar gains a WhatsApp share.
- **Not changed:** no API, no WhatsApp Business account, and no
  server/schema/money/numbering/issued-invoice change; `react-icons/fa6` was
  already installed.
- **Prompt:** `prompts/whatsapp-share-2026-10.md`.
- **Commit:** `8789a82` (merged as `9b7ed61`).
- **Checks (2026-10-30):** `pnpm test` → **854 passed / 86 skipped** (5 new
  tests); `pnpm typecheck` clean; `pnpm check` exit 0 with 359 pre-existing
  warnings.

### 2026-10-30 — T10 accountant export quality (tax split + signed credit notes)

- **Question the decision:** which accounting tools do the accountants actually
  use, and why were QuickBooks/Xero connector targets chosen? A real
  (anonymized) accountant export request is still needed to match column names
  exactly.
- **Premise check:** the 1000-row truncation and formula injection were already
  fixed in `ca53467` (`prompts/csv-import-export-hardening.md`). What remained:
  the CSV had only `invoiceNumber,customerName,currency,total,status,issueDate,
  dueDate` — no VAT/WHT split, no `documentType`, and `document_type` was not
  even selected, so credit notes exported as positive revenue.
- **User answer 2026-10-30:** proceed with the **standard audit now**; match a
  real accountant request later. Column names/order are therefore **provisional**.
- **What shipped:** `loadAllExportInvoices` selects `document_type`; the CSV
  header is now
  `invoiceNumber,customerName,documentType,currency,subtotal,vat,withholdingTax,total,status,issueDate,dueDate`.
  `subtotal` ← `compliance.subtotal`, `vat` ← `compliance.totalTax`,
  `withholdingTax` ← `compliance.withholdingTaxAmount`, and `total` keeps the
  existing payable precedence. Credit notes negate all four money columns;
  standard/debit/proforma stay positive. Money columns stay numeric and
  unguarded; the formula guard stays on free-text columns; the NRS
  informational disclaimer stays line 1.
- **Verified against live data:** the stored snapshot is populated (e.g.
  `subtotal 150000 / totalTax 11250 / netPayable 161250`) and all 62 live
  invoices are `standard` (60) or `proforma` (2). No credit/debit notes exist
  yet, so that branch is covered by unit + paging tests rather than live data.
- **Not changed:** no schema/migration/RLS/numbering/issued-invoice change, and
  no NRS-clearance language.
- **Open input:** one real (anonymized) accountant export request plus the
  accounting tools used, so columns/order can be matched exactly.
- **Prompt:** `prompts/accountant-export-quality-2026-10.md`.
- **Commit:** `a1c32d5`.
- **Checks (2026-10-30):** `pnpm test` → **854 passed / 86 skipped** (5 new
  tests); `pnpm typecheck` clean; `pnpm check` exit 0 with 359 pre-existing
  warnings.


### 2026-10-30 — T8 responsive verification (real browser) and the clipped public invoice

- **Question the decision:** is T8 "responsive" actually verified? The earlier
  pass asserted `flex-wrap`/`min-w-0` and source strings. The user rejected that
  as intent, not evidence: "Treat T8 as unverified until you've looked at it."
- **User answer 2026-10-30:** verify by looking at rendered layouts, in priority
  order: public invoice page, builder drag-and-drop line items, invoices ledger
  at 375 px, sidebar/⌘K (which needs a visible search button on a phone).
- **What the look found:** a real, severe defect. On the public invoice page the
  invoice paper stayed at its natural 595 px because `useResizeObserver` only
  attached on mount — the page returns a loader first, so the ref was `null` and
  the observer never attached. `paperScale` fell back to `0.986555`, and the
  invoice was clipped by 134/106/87 px at 320/375/414 while
  `documentElement.scrollWidth` still equalled the viewport, so the content could
  not even be scrolled to. The total read `NGN 16…`.
- **Fix:** the hook now attaches when the element mounts and clears when it
  unmounts (client layout effect so the measurement lands before paint).
  Measured after: paper 280/335/374/587 px, zero overflow at 320/375/414/768.
- **Also fixed:** the three floating share actions were 32×32 px (now 44×44), and
  the Pay-by-transfer account number had no one-tap copy (now `select-all` plus a
  "Copy account number" button). The account-number state was verified by
  injecting a charge into the read-only GET response in the browser; **no real
  charge was created**.
- **Durable check:** `e2e/public-invoice-responsive.spec.ts` +
  `pnpm test:e2e` (needs `E2E_PUBLIC_TOKEN`). Proven non-vacuous: the old hook
  fails 320/375/414 and passes 768.
- **Still unverified:** the builder drag-and-drop, the ledger at 375 px, and the
  sidebar/⌘K, because none of the five `better_auth.user` rows has a known test
  password. They stay unverified rather than assumed working; a test login is
  needed. `create-invoice-panel.responsive.test.ts` asserts source strings and is
  **not** layout evidence.
- **Prompt:** `prompts/whatsapp-share-2026-10.md`.

### 2026-10-30/31 — T8 authenticated surfaces: real session, three defects found

- **Question the decision:** the builder, ledger and sidebar were declared
  "unverified — needs a login". How should a session be obtained?
- **User answer (2026-10-30):** "Create a dedicated QA user".
- **How it was done safely:** a second dev server on `:3001` with
  `RESEND_API_KEY` set to a deliberately invalid value. `RESEND_API_KEY` is
  required and non-empty in `src/env.ts`, so it cannot simply be blanked; an
  invalid key makes Resend reject the send and `sendOnboardingEmail` swallows
  the failure. Confirmed: one failed send attempt, **no email delivered**.
  The QA user is `qa-responsive@invoicly.test` (workspace auto-provisioned by
  `ensureWorkspaceForUser` on first sign-in). No production user was touched and
  no invitation was sent.
- **Touch drag works — the suspicion is refuted.** Line-item reordering was
  driven with real CDP `Input.dispatchTouchEvent` (touchStart → 14 touchMove
  steps → touchEnd). Order flipped `FIRSTLINE, SECONDLINE` →
  `SECONDLINE, FIRSTLINE`. The handle is 32×32 with `touch-none` and
  `PointerSensor` at 5 px activation distance, which is adequate.

**Defects found and fixed (all verified in a real browser at 320/375/414 px):**

1. **The global search was unreachable on every phone.** The search field in
   `DashboardLayout.tsx` was `hidden … md:flex`, and the palette's only other
   entry point was `⌘K` — a key a phone does not have. A `md:hidden` icon button
   now opens the palette. This also violates `design.md:338` ("No hover-only
   affordances. Everything reachable by keyboard.") at mobile widths.
2. **The builder's document-type strip overflowed.** `flex w-fit` with no
   wrapping pushed "Pro-forma" out of the paper and squeezed labels to
   "Pro form…". Now `flex w-fit max-w-full flex-wrap`: all four tabs are fully
   visible and untruncated at 320/375/414.
3. **The ledger table was 755 px wide in a 286 px scroller at 320 px**, so the
   Amount column was never visible at rest. `DataTableColumn` gained an optional
   `hideBelow` (`sm|md|lg` → `hidden md:table-cell`), and the `Issued` and `Type`
   columns step out below `md`. Table width drops 755 → 551 px.
   Desktop is byte-identical: the class only applies below the breakpoint.
- **Header title at 320 px:** adding the search button squeezed the breadcrumb
  to "Inv…", which reads as a fault. The page title is now hidden below 360 px
  (the page heading still names the screen). At 375/414 it renders in full.
- **Durable check:** `e2e/authenticated-responsive.spec.ts` (9 tests across
  320/375/414, gated on `E2E_EMAIL`/`E2E_PASSWORD`, read-only — the builder is
  never submitted). Proven non-vacuous: reverting all three fixes fails all
  three tests at 320 px.
- **Reported, not changed:** the ledger still needs one horizontal swipe to see
  Amount at 320 px (all data is reachable; the partial next column is the
  conventional scroll hint). The status filter pills likewise scroll. A mobile
  card layout would remove the swipe but is a design change, not a bug fix, so
  it is left to the user.
- **Also noted, not changed:** the header's icon buttons are 36×36 px, below the
  44 px touch floor applied to the public page. Expanding all four plus the
  burger leaves ~16 px for the breadcrumb at 320 px, so this needs a design
  decision (fewer controls, or a second row) rather than a one-off size bump.

### 2026-10-31 — Observed: sign-in throws Cloudflare 1101 roughly one time in three

**Not caused by this change; found while running the authenticated e2e spec
against the deployment.**

- `POST /api/auth/sign-in/email` on production returns Cloudflare **error 1101**
  ("Worker threw a JavaScript exception") for roughly 1/3–1/2 of requests, with
  an otherwise-valid payload. Measured 10 sequential calls: `500 200 500 200 500
  500 200 200 500 200`. It still fails with 3 s spacing, so it is not request
  concurrency.
- It reproduces on the **previous** deployment (`f5d3e82b`) as well as the
  current one, so it predates the T8/UI work.
- Reads are unaffected: `GET /api/auth/get-session` returned 200 six times out of
  six. Only the write path (session creation) throws.
- Local dev is unaffected, which points at the Worker runtime. `src/lib/auth.ts`
  builds a module-scope `pg.Pool`; `pg` inside Workers depends on the
  `pg-cloudflare` socket shim, and `compatibility_flags: ["nodejs_only"]` is not
  the issue — `nodejs_compat` is present in `dist/_worker.js/wrangler.json`.
- **Cause not confirmed.** `wrangler whoami` fails ("Failed to automatically
  retrieve account IDs"), so `wrangler pages deployment tail` could not be used
  to read the real exception. This needs either a re-authenticated wrangler
  session or the Cloudflare dashboard's deployment logs.
- **Impact:** email/password sign-in intermittently fails for real users. If the
  true pilot count is zero (Q-F still unanswered) this has been invisible.
- **Left unfixed deliberately:** changing the auth database handle is a risky,
  non-trivial change to the login path and belongs in its own slice with logs
  in hand, not as a side effect of a UI task.
- **Consequence for tests:** `e2e/authenticated-responsive.spec.ts` is reliable
  against local dev but will flake against a deployment until this is fixed,
  because its `signIn` helper asserts a 200.

### 2026-10-31 — Fix: intermittent sign-in 1101 (module-scope `pg.Pool`)

- **Question the decision:** sign-in fails ~1/3-1/2 of the time on production and
  predates the UI work. TIN migration was the chosen next slice. Which first?
- **User answer (2026-10-31):** "Fix sign-in first (Recommended)" — it affects
  real users.
- **Cause (verified in the Worker runtime, not inferred):** `src/lib/auth.ts`
  built a module-scope `pg.Pool`. A Worker invocation owns its sockets and the
  runtime cancels outstanding I/O when the response is returned, so the pooled
  client outlived its invocation dead. The next request was handed that client,
  its query never settled, and the runtime answered
  `Uncaught Error: The Workers runtime canceled this request because it detected
  that your Worker's code had hung and would never generate a response.`
  (HTTP 500 / Cloudflare 1101, in 12-28 ms versus 1.2-1.9 s for a real success).
- **Refuted hypothesis:** scrypt. An **unknown email** — which never verifies a
  password — failed identically (`401 500 401 500 ...`). Measured for the record:
  `@noble/hashes` scrypt at better-auth's parameters is ~212 ms CPU / 32 MB per
  verify, and both 1.8.0 and 2.2.0 ship a no-op
  `export const nextTick = async () => { };`.
- **Fix:** `src/server/auth-database.ts` provides `createAuthPool` (no connection
  outlives its invocation) and `withAuthConnection` (all queries in one auth
  request share one connection, closed once at the end). `auth.handler` is
  wrapped at all three call sites: `src/routes/api/auth/$.ts`,
  `src/routes/api/auth/$first/$second.ts`, `src/server/security-stepup.ts`.
- **Why the second half mattered:** with one connection per acquisition the count
  of 500s was already zero, but sign-in took 3.7-8.0 s because a fresh
  connection to Supabase's pooler measured 0.6-0.9 s from Node. Sharing one
  connection per request returned it to 1.5-2.2 s.
- **Untouched, deliberately:** password hashing, session shape, cookies, route
  contracts, numbering, money. The five `better_auth.account` credential hashes
  are byte-identical (161-char `salt:hex`), so no existing user is invalidated.
- **Verified in the real Worker runtime** (built `dist`, `wrangler pages dev`,
  real `DATABASE_URL`): sign-in ×10 → all 200; unknown email ×4 and wrong
  password ×4 → all 401; 4 rounds × 5 concurrent → 20/20 200; worker log shows 0
  "hung", 0 uncaught, 0 crashes; real-browser sign-in 5/5 lands on `/invoices`
  with a live session.
- **Tests:** `src/server/auth-database.test.ts` (8 tests) pins both properties.
  Mutation-checked: making `connect()` ignore the request scope fails 5 of the 8.
- **Checks:** `pnpm test` 863 passed / 86 skipped, `pnpm typecheck` clean,
  `pnpm check` exit 0 / 359 pre-existing warnings.
- **Harness note:** the local reproduction passed
  `--binding BETTER_AUTH_URL/SITE_URL=http://localhost:8788` so the local origin
  was trusted. Production trusted origins were separately confirmed correct:
  a `callbackURL` on the production origin is accepted, a foreign one is rejected
  with `INVALID_CALLBACKURL`.
- **Known remaining cost (proposal, not applied):** every authenticated request
  still pays one connection (~1-2 s to the EU pooler), because a Worker socket
  cannot outlive an invocation. Cloudflare **Hyperdrive** is the structural fix
  and would need an infrastructure decision (plan, Hyperdrive config, and an
  extra connection string) before any code change. Recorded here so the latency
  is not mistaken for a new defect.

---

## 2026-11-01 — sign-in 1102 is a CPU-budget limit; Invoicly moves to a Node host

**Task ID:** `auth-signin-1101-2026-11`, `vps-node-deployment-2026-11`

**Question.** The 1101 dead-pool fix (`c541839`, deployed `47c0d657`) removed the
"hung Worker" error, but `POST /api/auth/sign-in/email` then failed with
Cloudflare **1102** / `exceededCpu` (`Worker exceeded CPU time limit.`). Is that
fixable in code, and if not, how should we host the app?

**Answer (user, 2026-11-01).** First "test 3 & 2 so far it runs on cloudflare"
(both options), then, after the results below, **"go for option 3 i will host it
on a VPS ... i don use docker there but i do commit using what linux already
provides meaning i let them run as a service"**, on `invoicly.variadic.ng`, port
`8490`.

**Finding.** The 1102 is a platform budget, not an application defect.
`usage_model: "bundled"`; Cloudflare documents 10 ms (Free) / 50 ms (legacy
Bundled) CPU per request with termination once an isolate hits it consistently.
Measured on the edge: a `get-session` with a real session cookie (DB lookup, no
scrypt) costs 15-20 ms; sign-in costs 131-146 ms because better-auth runs one
scrypt on every attempt — including for unknown emails, as a timing equalizer
(`dist/api/routes/sign-in.mjs:196/202/208`). The scrypt parameters are fixed by
the stored `${salt}:${keyHex}` credential format, so the cost is irreducible.

**Tested and rejected: option 2 (free CPU reduction).** A native `node:crypto`
scrypt proved byte-identical to better-auth's `@noble/hashes` scrypt (verified
against the live QA hash and a fresh hash), giving 0/15 -> 9/15 on a fair
alternating A/B. It is a strict improvement but 142 ms still cannot fit 10-50 ms.
Reverted at the user's direction.

**Chosen: option 3 (Node host).** The Nitro `node-server` build runs without a
per-request CPU cap. Implemented: `AUTH_DB_MODE=pool` (a real `pg.Pool` on Node;
the Worker-safe invocation strategy stays the default and Cloudflare support stays
in the repo), auth hardening, and `deploy/` (systemd + env template + nginx).

**Security hardening applied to auth (same date, user: "totally hardened and
enterprise level"):**

- Explicit rate limiting: sign-in/sign-up pinned at 3 per 10 s per IP; password
  reset and forget-password capped at 5 per hour (they were uncapped at the
  general 100-per-10 s default).
- `advanced.ipAddress.ipAddressHeaders: ["x-forwarded-for"]` pinned, and nginx
  **replaces** that header with `$remote_addr`. better-auth reads the *first*
  entry, so appending would make the rate-limit key spoofable.
- `minPasswordLength: 12`, `maxPasswordLength: 128`, and
  `revokeSessionsOnPasswordReset: true`.
- `BETTER_AUTH_SECRET` must be >= 32 characters (fail fast at boot).
- Every auth log line is email-redacted and capped at `warn`
  (`src/server/auth-logger.ts`).
- systemd sandboxing, root-only `0600` env file, loopback-only bind, TLS 1.2+,
  HSTS and security headers in nginx.

**Not changed:** password hashing (better-auth's own scrypt is restored; the
stored hashes are untouched), cookie shape, tenancy, money, numbering, and the
Supabase schema. No RLS, migration, or issued-invoice behaviour was touched.

**Evidence.** `pnpm test` 880 passed / 86 skipped; `pnpm typecheck` clean;
`pnpm check` exit 0 / 359 pre-existing warnings;
`systemd-analyze verify deploy/invoicly.service` exit 0. Pool mode measured on the
VPS-equivalent Node run: authenticated request 1.0-2.4 s -> 0.4-0.7 s, sign-in
1.6-2.0 s -> ~0.7 s. `nginx -t` was not run (nginx is not installed here).

---

## 2026-11-01 — the Nigerian TIN format widens from 10 to 10-12 digits

**Task ID:** `tin-length-10-12-2026-11`

**Question.** The TIN rule accepted exactly 10 digits. Is that correct, and does
the check block a save?

**Decision (recorded earlier, 2026-10-30).** `tin_format` is a **warning**, not a
block, because the exact Nigerian TIN structure is UNCONFIRMED (SPEC 6.2 item 4;
a provider sample even shows a dashed TIN). `tin_required` and `tin_placeholder`
stay blocking.

**Finding.** The 10-digit-only shape was too narrow. NRS guidance and mainstream
accounting tools (Zoho Books) describe a **10-12 digit** TIN, so a strict
10-digit rule can flag a valid customer TIN. Widened the canonical rule to
`^\d{10,12}$` (`src/features/compliance/supplier-profile.ts`:
`NIGERIA_TIN_MIN_DIGITS = 10`, `NIGERIA_TIN_MAX_DIGITS = 12`). The placeholder
rule (all-same-digit / explicit list) is unchanged and still blocking; a 10-12
digit all-same value is a placeholder, not a TIN.

**SQL mirrors.** The two TIN-rule mirrors
(`20261016000001_supplier_profile_validation_flags.sql`,
`20261019000000_einvoice_b2_buyer_profile_flags.sql`) are **already applied**, so
they are left byte-for-byte untouched and their parity tests now pin the
historical `^[0-9]{10}$` rule. The widened rule lands in a **new, reversible,
flag-only migration**, `supabase/migrations/20261101000000_widen_nigeria_tin_length.sql`,
scoped to rows already flagged `tin_format` (a fresh workspace's `needs_review` +
empty issue list is never touched), idempotent via `is distinct from`, with a
comment-only reversal. It has **not been applied** to the live database: the
project's migration ledger stores `<timestamp>_<name>` versions that must match
the filename, which only the file-based pipeline (`supabase db push`) produces.
The migration is a verified no-op today (0 supplier/buyer rows flagged
`tin_format`, 0 rows with an 11/12-digit TIN), so leaving it for the next deploy
is safe.

**Not changed:** the `tin_format` severity, `tin_required`/`tin_placeholder`
blocking behaviour, the applied migrations, money, numbering, issued-invoice
immutability, and the audit-log guards. No NRS or provider contact was made.

**Evidence.** `pnpm test` 896 passed / 86 skipped (was 880 — 16 new tests);
`pnpm typecheck` clean; `pnpm check` exit 0 / 359 pre-existing warnings. The
migration SQL was executed inside `begin; … rollback;` against the live database
and parsed cleanly. Read-only live counts: 0 flagged `tin_format`, 0 rows with an
11/12-digit TIN.

---

## 2026-11-01 — T10 step 1: one accountant export format, two files (CSV + XLSX)

**Task ID:** `accountant-line-export-2026-11`

**Question.** T10 (export quality) was split into a four-step build order. What
does step 1 deliver, and where is the contract documented?

**Decision (user, 2026-11-01).** Step 1 = a **generic accountant export with one
row per invoice line**, usable for ledger posting, in **both** CSV and Excel —
and `docs/EXPORT-FORMATS.md` written first as the column-contract document. Every
column carries a language tag (`[stored]` / `[derived]` / `[computed]` /
`[inferred]`) so derived number is never mistaken for authority or NRS data.

**Design rules (money).** All money math is kobo integer arithmetic
(`priceToKobo` largest-remainder allocation, `Number.isSafeInteger` guard),
reconciled exactly to the stored compliance snapshot: Σ lineGross = Subtotal,
Σ lineDiscount = invoice discount, Σ vat = stored VAT (weighted over standard
lines only), Σ(lineNet+vat) = grandTotal in every discount/tax mode. WHT stays
invoice-level only (Q-H). Credit notes negate every money column, as the
existing CSVs already do.

**Legacy rules.** Rows whose stored lines do not sum to the stored subtotal get
the residual on the LAST line (stored snapshot is always authoritative); rows
without line items get one synthetic `"(no line items recorded)"` row; a
malformed discount combination degrades to no discount rather than aborting the
whole workspace export.

**Storage.** The XLSX workbook is stored base64-encoded in
`invoice_exports.content` (text column) and decoded on download with the
SpreadsheetML MIME. The disclaimer lives in cell A1 (CSV: leading quoted line).

**Migration.** `20261102000000_invoice_export_kinds_accountant.sql` widens the
`invoice_exports_kind_check` constraint from four kinds to six
(`accountant_lines_csv`, `accountant_lines_xlsx`). Reversible: the reversal
deletes any rows using the new kinds and restores the original four; no existing
row is rewritten. **Applied:** yes (2026-11-01, file-based `supabase db push`;
see the 2026-11-01 "migration push" decision below). Live
`invoice_exports_kind_check` now admits all six kinds, so the new export buttons
can persist.

**Not changed:** the four existing CSV/JSON kinds' row output (only an additive
`template_settings` key inside `normalized_accounting` JSON rows), money,
numbering, issued-invoice immutability, and the audit-log path. No NRS or
provider artifacts were consulted; T10 steps 2 (TaxPro Max-shaped VAT schedule),
3 (QBO/Zoho/Xero import files) and 4 (received-WHT tracker) remain not built.

**Evidence.** `pnpm test` 921 passed / 86 skipped (was 896 — 25 new tests,
including a SheetJS round-trip and the four pinned identities for every
discount/tax mode); `pnpm typecheck` clean; `pnpm check` exit 0 / 359
pre-existing warnings. The tenant-isolation coverage guard classified the new
exported serializer `buildInvoiceExportArtifact` as `pure`.

---

## 2026-11-01 — migration push: four pending migrations applied to live

**Task ID:** `migration-push-2026-11`

**Question (user).** "Run the push and then start step 2." Apply the pending
file-based migrations to the live project (`kbexydkmmfabfutgkbxn`)?

**Answer (user, 2026-11-01).** Yes — apply, then begin T10 step 2.

**What was pending.** `supabase migration list --linked` showed four local
migrations unapplied — `20261028000000_einvoice_paystack_webhook_safety`,
`20261029000000_scheduler_pg_cron`,
`20261101000000_widen_nigeria_tin_length`,
`20261102000000_invoice_export_kinds_accountant` — plus a **remote-only** ledger
row `20261029161459` whose `name` is `20261029000000_scheduler_pg_cron` (the
version an earlier MCP `apply_migration` stamped from `now()`, so it could not
match the filename version). The remote-only row made `supabase db push` refuse
("Remote migration versions not found in local migrations directory").

**Resolution.** The MCP-applied scheduler effects were already live and the
local file is written idempotent (`create unique index if not exists`, guarded
extension creation, `create or replace function`, unschedule-then-`cron.schedule`
by jobname), so re-running it is safe. The remote-only ledger row was removed
with `supabase migration repair --status reverted 20261029161459` (ledger-only;
no object or data touched), then `supabase db push --linked` applied all four.

**Post-push verification (read-only SQL on live).**

- Ledger `>= 20261028` is exactly the four filenames; `20261029161459` is gone.
- `invoice_exports_kind_check` now admits `accountant_lines_csv` and
  `accountant_lines_xlsx` (six kinds total).
- Scheduler is intact and **not duplicated**: `cron.job` holds exactly one active
  `invoicly-scheduler-tick` (total jobs = 1), the
  `reminder_events_invoice_stage_channel_unique` index exists, and
  `invoke_scheduler_tick` exists. (Push NOTICE: the unique index already existed,
  skipping — the intended idempotent path.)
- `confirm_paystack_payment` still carries the `invoice_canceled` guard and the
  structured `{ok, reason}` result.
- TIN widening remains a data no-op: 0 rows flagged `tin_format` (supplier or
  buyer); the one pre-existing `tin_placeholder` supplier flag is untouched
  (the migration is scoped to `tin_format` only).

**Not changed.** No schema object outside these four migrations; money,
numbering, issued-invoice immutability, and the audit-log path untouched. No NRS
or provider contact. The earlier "(superseded below)" note about the scheduler
migration being written-but-not-applied is now fully resolved: the effects were
live via MCP and are now also recorded under the correct filename in the ledger.

---

## 2026-11-01 — T10 step 2: provisional TaxPro Max-shaped VAT sales schedule

**Task ID:** `taxpro-vat-schedule-2026-11`

**Question.** After the migration push, what does T10 step 2 deliver, and how
do we handle the missing official TaxPro Max sample?

**Decision (user, 2026-11-01).** Start step 2: a VAT sales schedule shaped like
TaxPro Max with `"0"` for unknown buyer TINs. Because no official sample exists
(human input still open), the **column order and CSV-vs-XLSX choice are
explicitly provisional**, tagged as such in `docs/EXPORT-FORMATS.md`; the
artifact never claims TaxPro Max/NRS validation.

**Shape (new kind `vat_sales_schedule_csv`).** One row per invoice (line detail
already ships as the accountant export). Columns: `supplierTin`, `customerTin`,
`customerName`, `invoiceNumber`, `invoiceDate`, `description`, `taxableAmount`,
`vatAmount`, `totalAmount`, `documentType`, `currency`.

**TIN `0` rule.** `customerTin` comes from the invoice's linked
`clients.tax_id`; `supplierTin` from `workspaces.tax_id`. Either prints the
literal `0` when blank, malformed, a placeholder/all-same-digit value, or
(buyer) unlinked. The rule reuses `validateSupplierTin` so buyer and supplier
cannot drift. This is a filing convenience, never a verified TIN.

**Taxable base.** Recomputed exactly as `calculateInvoiceCompliance`: only
before-tax/line discounts reduce `taxableBase`; an after-tax discount does not.
Exclusive: `taxable = base`, `total = base + VAT`. Inclusive: `taxable = base −
VAT`, `total = base`. So `taxableAmount + vatAmount = totalAmount` in every
mode and `vatAmount` is the stored `compliance.totalTax` (never re-derived).
For an after-tax discount `totalAmount` is the pre-discount VAT-able total, so
it can exceed `grandTotal`; documented. Credit notes negate all money columns;
`description` is the first line name (formula-lead guarded).

**Plumbing.** `loadAllExportInvoices` now selects `customer_id` and resolves the
buyer TIN from a paged `clients` map; `createInvoiceExport` selects
`workspaces.tax_id` and passes `{ sellerTin }` into the builder. The builder gains
an optional 4th `meta` arg (backward-compatible with existing 3-arg calls).

**Migration.** `20261103000000_invoice_export_kinds_vat_schedule.sql` widens
`invoice_exports_kind_check` from six to seven kinds. Additive and reversible;
the reversal (comment-only, never auto-run) restores the six kinds. The applied
`20261102000000_invoice_export_kinds_accountant.sql` is untouched. **Applied**
to live 2026-11-01 via `supabase db push`; the live constraint admits
`vat_sales_schedule_csv`, and a probe insert was accepted then rolled back.

**Not changed.** Existing kinds' output, money, numbering, issued-invoice
immutability, audit-log path. No NRS/provider contact. Steps 3 (QBO/Zoho then
Xero) and 4 (received-WHT tracker, proposal only) remain not built.

**Evidence.** `pnpm test` 943 passed / 86 skipped (was 921 — 22 new tests);
`pnpm typecheck` clean; `pnpm check` exit 0 / 359 pre-existing warnings. The
NRS honesty guard rejected "FIRS" in the new UI copy (SPEC A1-A3); the card
now reads "TaxPro Max VAT filing".



---

## 2026-11-01 — T10 step 2 correction: Rev360 replaces TaxPro Max

**Task ID:** `rev360-vat-schedule-2026-11`

**Question.** The user supplied 2026-11-01 export research: is the step-2
TaxPro Max-shaped VAT sales schedule still valid?

**Answer (user research, 2026-11-01).** No. NRS **retired TaxPro Max and
replaced it with Rev360** (selfservice.nrs.gov.ng, live around 30 April 2026;
one source says 10 June 2026). Every earlier "TaxPro Max" reference must read
"Rev360 (formerly TaxPro Max)". The Rev360 VAT sales-schedule template is not
public, so its layout is unverified.

**Decision.** Replace the provisional `vat_sales_schedule_csv` with
`vat_sales_schedule_xlsx`:

- **Six fields, exact order:** `beneficiary_name`, `beneficiary_tin`, `item`,
  `item_cost`, `item_description`, `vat_status`.
- **XLSX**, one row per invoice **line** (not per invoice). A1 =
  `NRS_INFORMATIONAL_DISCLAIMER`; A2 = "Unverified layout - verify against your
  Rev360 VAT sales-schedule template before filing."; row 3 = header.
- **`beneficiary_tin` = `0`** when the buyer TIN is unknown (blank, malformed,
  placeholder, or no linked client), reusing `validateSupplierTin`.
- **`item_cost`** = line extended amount (quantity × unit price); negated for a
  credit note. The unverified layout has no discount/VAT-amount column.
- **VAT status is a config table**, `REV360_VAT_STATUS_CONFIG` in
  `src/features/compliance/rev360-vat-status.ts` (provisional `VATable` /
  `Zero-rated` / `Exempt`). Never hardcoded in the exporter; a real template
  changes only the config.
- **Seller TIN is dropped** (the six-field list has no seller column; Rev360
  identifies the seller by login).

**Migration.** `20261104000000_invoice_export_kinds_rev360_vat_schedule.sql`
replaces `invoice_exports_kind_check` with the six prior kinds +
`vat_sales_schedule_xlsx`, removing the retired `vat_sales_schedule_csv`. No
row used the retired kind (verified: zero rows). Reversible; the applied
`20261103000000` migration is untouched.

**Not changed.** Money, numbering, issued-invoice immutability, audit-log path.
Steps 3 (QBO/Zoho then Xero) and 4 (received-WHT tracker, proposal only) remain
not built.

---

## 2026-11-01 — Answers logged from the export-format research (Q-D, Q-F, Q-H)

**Task ID:** `rev360-vat-schedule-2026-11`

- **Q-D (target segment) — recommended, awaiting confirmation.** Serve **small
  businesses under ₦1bn turnover only** for the next release. Medium taxpayers
  (₦1bn–₦5bn) are already in the e-invoicing mandate (from 1 July 2026,
  enforcement January–March 2027) and Invoicly's sandbox cannot serve them; do
  not use compliance claims aimed at them. **Status: unconfirmed.**
- **Q-F (real pilots) — OPEN, user must fill in.** Weekly-active businesses
  ___, paying ___, names/sectors (no personal data) ___. If zero, write `0`.
  The agent must not invent a number. **Status: blocked.**
- **Q-H (WHT and payable) — recommended, pending provider/accountant.** Keep
  invoice totals at **gross**; show WHT as a separate payment-time deduction;
  when a real submission payload is built, send the gross figure as payable
  unless the provider's schema says otherwise. Confidence: likely for Nigerian
  practice, unknown for the NRS payload. **Status: provisional.**

---

## 2026-11-02 — Rev360 addendum: paste-ready VAT data, Tax ID types, WHT credits

**Task ID:** `rev360-vat-schedule-2026-11` (step 2 follow-up)

**Question.** The 2026-11-02 addendum to `export-formats-and-answers.md`
corrects the Rev360 VAT design and the Tax ID rule. What changes now?

**Answer (user research, 2026-11-02).**

- **Rev360 VAT is a schedule-based official Excel workbook.** The user fills
  the Sales/Purchases/Adjustments sheets and the VAT Return Form sheet
  auto-populates; guides warn that editing/hiding that sheet breaks the upload.
  Invoicly must **not** generate an uploadable replacement. It now exports
  **paste-ready Sales-sheet rows**: `beneficiary_name`, `beneficiary_tax_id`,
  `item`, `item_cost`, `item_description`, `vat_status`, `product_code`,
  `invoice_number`, `invoice_date` (one row per line). Row 2 of the sheet says
  "Paste into the official Rev360 template. Layout not verified against the
  live template."
- **Tax ID accepts TIN, NIN or RC number.** Under the 2024 WHT regulations a
  NIN (individuals) or RC number (companies) is acceptable where a TIN is not
  available. The buyer Tax ID cell now accepts a 10-12 digit TIN/NIN or a
  canonicalised RC number; unknown still prints `0`. The broader product
  rename ("Tax ID (TIN, RC number or NIN)") and recording the ID kind are
  **not yet implemented** — they need a stored type field and UI changes.
- **VAT status and product codes stay config**, defaulting blank. Product codes
  are empty because the sources do not explain them; never invent codes.
- **Seller Tax ID prominence** and the missing-Tax-ID WHT warning are product
  changes that alter the invoice layout; **awaiting user approval** (T-protocol).
- **WHT credit tracker** stays a proposal. The addendum's five questions must be
  answered before it is written. Do not build.
- **Step 3 export settings:** date format is a user setting (default
  `DD/MM/YYYY`, shown to the user); Zoho auto-numbering defaults **off** so
  Invoicly numbers survive; QuickBooks keeps custom numbers only with "Custom
  transaction numbers" on. Not built yet.

---

## 2026-11-02 — Next slice, invoice Tax ID layout, Tax ID kind storage

**Task ID:** `qbo-invoice-export-2026-11`

**Question 1.** What should I build next?

**Answer (user, 2026-11-02).** Proceed to T10 **step 3**: the canonical flat
export, then QuickBooks → Zoho → Xero, behind configurable headings. Diff
against the real vendor template files when they are supplied.

**Question 2.** Do you approve changing the invoice PDF/public page to show the
seller's Tax ID prominently (with a Settings warning when it is missing)?

**Answer (user, 2026-11-02).** **No — "sometimes simple invoice just be needed
so find a sweet spot".** Do not force the seller Tax ID onto every invoice
layout. A conditional/opt-in treatment is required before any layout change;
the missing-Tax-ID Settings warning is still acceptable.

**Question 3.** If we implement the TIN/NIN/RC Tax ID change, how should we
record which kind it is?

**Answer (user, 2026-11-02).** **Add a `tax_id_type` column** (additive,
reversible) and backfill by shape (10-12 digits = TIN/NIN, `RC` = RC). Not
implemented in this slice; it stays queued after step 3.

---

## 2026-11-02 — T10 step 3: canonical accounting rows + QuickBooks import

**Task ID:** `qbo-invoice-export-2026-11`

**Decision.** Ship one canonical typed per-line row model
(`canonicalAccountingLines`) and the first target profile,
`qbo_invoices_csv`, instead of a separate exporter per accounting system.
Every money value comes from `accountantRowsForInvoice`, so the kobo identity
is derived once and targets cannot drift.

- QuickBooks uses the vendor invoice columns exactly, first line, with no
  in-file disclaimer row (documented exception: importers reject a leading
  row). The screen and audit entry carry the informational framing.
- Dates default to `DD/MM/YYYY`; the format is a builder option and a persisted
  export setting is deferred to the Xero slice (Xero depends on the
  organisation's regional settings).
- `Terms` is blank (Invoicly stores days, not a QBO term name) and
  `Item Tax Code` is a blank-default config table (`QBO_ITEM_TAX_CODE_CONFIG`).
- Excluded with returned warnings: credit notes, discounted invoices, invoices
  outside the workspace base currency, and invoices without a customer name.
- Hard limits of 100 invoices / 1,000 rows; above either the export aborts
  rather than truncating.
- Incidental fix: CSV text cells now use RFC 4180 quoting instead of JSON
  escaping, because a quoted value in a vendor import must be doubled, not
  backslash-escaped.

**Not in this slice.** Zoho and Xero profiles; the persisted date setting; the
`tax_id_type` column; the conditional seller-Tax-ID invoice treatment; the
WHT tracker.

---

## 2026-11-02 — T10 step 3b: Zoho Books invoice import

**Task ID:** `zoho-invoice-export-2026-11`

**Decision.** Ship the second accounting-system target behind the same canonical
typed per-line row model as QuickBooks; no new money math.

- Zoho's import wizard **maps columns to fields**, so the profile ships a
  readable **provisional** header set (`ZOHO_INVOICE_HEADERS`) rather than a
  rigid vendor template. It is explicitly unverified until a real Zoho sample
  file is supplied.
- **Auto-generate Invoice Numbers must stay off** in the Zoho wizard so Invoicly
  numbers survive; the Exports card says so.
- Zoho's import help page caps the upload at **10 MB**; the export aborts above
  the byte cap rather than truncating. No row/invoice count is documented, so
  none is invented.
- `Tax Name` is a blank-default config table (`ZOHO_TAX_NAME_CONFIG`), never
  invented; `Tax Amount` carries the canonical line VAT. A taxable line with a
  blank tax name adds a warning telling the user to choose one in the wizard.
- Exclusions match QuickBooks for the same reasons: credit notes, discounted
  invoices, invoices outside the workspace base currency, and invoices without
  a customer name.
- No in-file disclaimer row (importer exception); the screen and audit entry
  carry the informational framing.

**Not in this slice.** Xero (fixed columns + persisted date setting); the
`tax_id_type` column; the conditional seller-Tax-ID invoice treatment; the WHT
tracker.

---

## 2026-11-06 — Gate 0: current-state contradictions reconciled (competitive build plan)

**Task ID:** `competitive-build-plan-2026-11`

**Question.** The competitive build plan (`build_plan.md`) was blocked on three
current-state contradictions the Goldfish review flagged. The user was asked
directly and answered.

**Answers (user, 2026-11-06).**

- **Data layer:** **Supabase Postgres + RLS** is live; Convex is not present in
  the checkout. `AGENTS.md` §1's "Convex + Better Auth" line was stale.
- **Host:** **Cloudflare Workers free** is production. This matches `AGENTS.md`
  §10 all along; the Node-VPS deployment (`deploy/`, `invoicly.variadic.ng:8490`,
  task `vps-node-deployment-2026-11` marked done) is **not** the live host. §10
  now says so explicitly so a future agent is not misled by the VPS record.
- **Name:** the product is **Invoicly** (`invoicly.cv`), with `invoicly` kept as the
  infrastructure/persistence slug.

**Changes.** `AGENTS.md` §1 (runtime, product name, data layer), §2 (brand),
§8 (dropped the stale Convex Phase-A clause), §10 (host clarification). No code,
schema, route, or migration touched.

**Residual conflict — tested and closed (2026-11-06).** The 2026-11-01 entry
recorded Cloudflare **1102 / `exceededCpu`** on sign-in. A live probe of
`https://invoicly.cv/api/auth/sign-in/email` on 2026-11-06 returned
`401 INVALID_EMAIL_OR_PASSWORD` three times, then `429` (rate limit), with no
500/1102. Sign-in works on the live host and the auth rate limit is active, so
the earlier CPU concern does not reproduce on the current deployment. The
`deploy/` VPS path remains an unused option.

**Still open (noted, not fixed here).** `AGENTS.md` §1 still references
`migration-plan.md`, which does not exist in this checkout (`ProductStrategy.md`
and `Architecture.md` are likewise absent). Fixing those references is a
separate documented change.

---

## 2026-11-27 — Account trial, read-only expiry, and a single paid plan (T11 pricing)

**Task ID:** `account-trial-entitlements`

**Question.** The marketing surfaces advertised a free trial and two paid plans
but nothing was gated by plan (`docs/AUDIT-2026-10.md` §6). Three product
decisions were put to the user.

**Answers (user, 2026-11-27).**

- **Trial length:** **14 days**, cardless, keyed to the **owner account**
  (`owner_id`), not per workspace. Chosen over 7/3 days so two weekly invoicing
  cycles pass before the paywall; marginal free-tier cost is ~₦0.
- **Expiry behavior:** **read-only**, strict at the database for every tenant
  write from the `authenticated` role. Exempt: exports (`invoice_exports`),
  workspace switching (`active_workspaces`), workspace creation, and account
  deletion. Public invoice pages (`anon`) and inbound payment collection
  (`service_role`/webhooks) stay live.
- **Paid plan:** **one plan**, "Pro", **₦12,000/month or ₦115,200/year**
  (20% annual saving, ₦9,600/month equivalent), including the full built
  feature set. One-time NGN checkout via **Bachs** (card or bank transfer);
  **no auto-renew** — renewal reminders instead. Bachs has no NGN recurring
  rail, and its native trial requires a card and is USD-only, which is why the
  trial is our own DB clock.
- **Internal accounts:** the operator account (`roxxam01@gmail.com`) and
  CI/live-test fixture users (ids prefixed `a10-`, `e2e-`, `test-`, `ci-`) get a
  never-expiring `internal` entitlement in the same migration.

**Changes.** New `account_entitlements` table + `entitlement_status` enum; a
`SECURITY DEFINER` write guard (`app.assert_account_can_write`, `PT403` /
`ACCOUNT_READ_ONLY`) on the user-writable tenant tables; an `AFTER INSERT ON
workspaces` seed and a backfill; `grant_plan_entitlement` for one-time paid
grants; Bachs plan checkout + webhook branch; entitlement-aware UI
(`useCanWrite`, dashboard banner, settings plan panel); one-plan pricing copy.
Migration `20261127000000_account_entitlements.sql` is **not applied to the
live database** — applying it flips existing accounts read-only after 14 days
and is a stop-and-ask action (`AGENTS.md` §13.5).

**Residual (noted).** The gate is **per account**, not per workspace. On
workspace-anchored tables (`clients`, `invoices`, `payment_transactions`, …) the
guard reads the **workspace owner's** clock, so a member writing into a lapsed
owner's workspace is refused. On the owner-scoped tables with no `workspace_id`
(`reminder_rules`/`_runs`/`_events`, `tax_profiles`, `collections_cases`,
`integration_sync_jobs`/`_logs`) the anchor is the row's own `owner_id`, so a
member who owns no workspace of their own has no row and their own writes are
not gated. Those are the member's own per-account rows, not the workspace's
invoices or clients. The UI banner/plan state is owner-scoped (RLS only exposes
a user's own entitlement row), so a member's banner may not reflect the owner's
lapsed state even where the write is blocked.

**Renewal semantics.** Fulfilment is replace-not-stack: `paid_until` is
`greatest(existing, period_end)` and `period_end` is computed when the checkout
is created, so renewing more than a few days early forfeits the remaining days.
The plan panel therefore only offers a **Renew** action inside the same 7-day
window as the reminder email, and says so explicitly.

**Bachs sandbox→live parity.** Sandbox and live are separate Bachs accounts with
identical request/response shapes; only the base URL and key change. The code
pairs each set of env vars with its own API and hosted-checkout host
(`sandbox-api` / `sandbox-checkout` vs `api` / `checkout`) and rejects a checkout
response from the other environment. `checkout.completed` is the only event
carrying `metadata`, and Bachs sends it **once the checkout is paid** — a short
bank transfer does not complete the checkout, so no fulfilment event fires. A
live plan grant additionally requires the **complete live config**, so the event
is bound to this deployment's own Bachs account; a deployment that sets only
`BACHS_LIVE_WEBHOOK_SECRET` fails closed rather than crediting an unknown
account. Sandbox plan events are acknowledged but never grant. This is held by
`src/server/bachs-live-parity.test.ts`, which runs every plan-path behaviour
under both environments and asserts identical outcomes apart from the documented
sandbox exception. Executed against the real Bachs sandbox: the exact plan
checkout body returned `201`, a `chk_` id and a `sandbox-checkout.bachs.io`
URL, with the plan metadata echoed; the same sandbox key against the live API
returned `401 UNAUTHORIZED` and created nothing.

---

## 2026-12-01 — Trial invoice ceiling, and reminders + recurring drafts pause at expiry (free-tier hardening)

**Task ID:** `trial-invoice-cap`

**Question.** The 14-day trial had no issuance limit, so a free account could
issue unlimited invoices, and the reminder sweep (which runs as `service_role`)
kept scanning, queueing and sending after the trial lapsed. Two more product
decisions were put to the user.

**Answers (user, 2026-12-01).**

- **Free ceiling:** **14-day trial + 10 issued invoices**, whichever comes
  first. The 10th invoice fills the trial; the next write is refused and a
  `trial` account at the ceiling is read-only, the same boundary a lapsed clock
  already enforces.
- **Automatic reminders at expiry:** **pause immediately**. Scanning, queueing
  and sending all stop for a lapsed trial or paid period. Already-queued events
  stay `queued` and resume on upgrade — data is never held hostage.

**Changes.** New migration `20261201000000_trial_invoice_cap.sql`, **applied to
the linked project on 2026-12-01** (user instruction: "use the live supabase"):

- `app.trial_invoice_cap()` = 10 (one SQL source; `TRIAL_INVOICE_CAP` in
  `src/lib/entitlement.ts` mirrors it for copy).
- `app.owner_issued_invoice_count(owner)` counts `document_type = 'standard'`
  with `status not in ('draft','canceled')` across every workspace the owner
  owns; a pro-forma quote consumes no slot.
- `app.owner_is_writable(owner)` is the one allow/deny rule shared by the guard
  and the sweep: internal → true, active with an unexpired `paid_until` → true,
  trial with an open clock **and** count < cap → true, else false; no row → true
  (the WP-1 fail-open).
- `app.assert_account_can_write()` is replaced in place (same OID, so the WP-1
  triggers stay attached) and delegates to `owner_is_writable`, raising
  `TRIAL_INVOICE_LIMIT_REACHED` when a live trial is over the cap and
  `ACCOUNT_READ_ONLY` otherwise. The workspace-owner anchoring and the
  workspace-owner-transfer check are preserved byte-for-byte.
- `public.current_owner_issued_invoice_count()` exposes only the caller's own
  count, granted to `authenticated`.
- `runReminderSweep` reads the batch's entitlements in **one** subrequest (not
  one per workspace) and skips a lapsed owner; the cursor still advances.

**Copy.** In-app read-only notices now name both causes ("trial ended or the
10-invoice limit reached"); the trial banner and plan panel distinguish the two
by `readOnlyReason`; marketing says "14 days or 10 invoices".

**Applied impact (verified against the linked project).** 114 trial owners
exist; exactly **1** is now read-only for the ceiling, and the single `internal`
owner at/over the cap stays writable. 55 triggers still point at the replaced
guard function (same OID), `app.trial_invoice_cap()` returns 10, and
`app.owner_is_writable()` fails open for an unknown owner.

**Residual (resolved 2026-12-01).** `runRecurringGeneration` also runs as
`service_role` and creates **drafts**. It is now paused for a lapsed account
too: a due schedule whose workspace owner's trial or paid period has ended is
skipped whole (no draft, no ledger row, `next_run_date` untouched), so the
period stays due and resumes on upgrade. The pause anchors on the workspace
owner, not the schedule row's `owner_id`, and fails open on a read error. With
this, a lapsed account produces no automatic output at all — no reminders, no
drafts.

## 2026-12-01 — Trial lifecycle emails and a near-cap nudge (free-tier hardening, continued)

**Question.** After the ceiling and the automation pause were live, what was the
highest-value next step? The boundary was enforced but **silent**: no email
warned a trial owner before the wall, and a lapse stopped reminders and
recurring drafts with nothing telling the owner why.

**Answer (user, 2026-12-01).** Build the **trial warnings + near-cap nudge**,
then measure the free-plan budget. Two emails, not three.

**Decision.** Two owner-facing notices cover the two moments an owner cannot see
coming; the invoice ceiling is a visible, in-product event (the editor is
read-only and the error is translated), so it gets the stronger in-app nudge
instead of a third email.

1. **Trial-ending warning** — sent once per trial clock, inside a 3-day window,
   only while the clock is still live. Idempotent on the `trial_ends_at`
   **value** (store the value, never the send time), exactly as
   `renewal_reminder_sent_for` is idempotent on `paid_until`.
2. **Trial-lapsed notice** — sent once after `trial_ends_at`, tracked by a send
   timestamp, including for an owner who already received the warning. It states
   the account is read-only, that reminders and recurring drafts are paused
   (and anything queued is kept), and that data/export/workspace switching still
   work.

**Recipient is the account owner**, never a workspace's customers: both RPCs
join `better_auth."user"` on the owner id, mirroring `list_due_renewals`.

**In-app nudge.** The dashboard trial banner now shows "N of 10 trial invoices
used — M left" while the trial is live, switching to the warning tone at ≤2
left; the read-only banner and the settings plan panel now name the paused
automations, so a lapsed owner is never left guessing why reminders stopped.

**Changes.** New migration
`20261201000001_trial_lifecycle_emails.sql` (authored; **not applied** — the
first send would follow the next tick after an approved apply + deploy):

- `account_entitlements.trial_reminder_sent_for` / `trial_lapsed_notice_sent_at`.
- `public.list_due_trial_warnings(p_days, p_limit)` and
  `public.list_due_trial_lapsed(p_limit)`: `security definer`, fixed
  `search_path`, revoked from `public/anon/authenticated`, granted to
  `service_role`, clamped (`p_days` 1..30, `p_limit` 1..50) — the WP-1 shape.
- `src/server/trial-lifecycle-emails.ts` (`runTrialLifecycleEmails`), a new
  `trial_lifecycle_emails` scheduler job placed with the other cheap mailers
  above the heavy sweep; Resend idempotency keys per owner+moment; a row is
  marked only after the provider accepts.

**Cost.** Two bounded RPC reads per tick plus one subrequest per email sent,
with send caps of 5 per sweep, so a tick stays well under the 50-subrequest
ceiling. Real volume is a handful a day.

**Status.** Migration authored and contract-tested; **not applied**. Applying it
sends nothing by itself; the first send would be the first cron tick after an
approved apply + Worker deploy. This is an operator step (AGENTS.md §13.5).

---

## 2026-12-04 — Strategy build-out M0: open product decisions D1–D9

**Task ID:** `strategy-m0-decisions`

**Sources.** `STRATEGY.md` (Vision, author-approved 2026-12-04) is the
acceptance policy; `docs/strategy/PLAN.md` (milestones M0–M8) sketches these
decisions and sequences the work.

**Status: questions with defaults, not answers.** The vision deliberately leaves
these calls to the author. A default is what the plan falls back to if no answer
is given; it is not an approval. No milestone that depends on one starts before
the answer is recorded here (PLAN.md M0). Answers get their own dated entry
below this one.

| ID | Question | Blocks | Default if forced |
| --- | --- | --- | --- |
| D1 | Which capabilities sit in each tier — create/preview/issue, delivery (public link, email, hosted PDF), wider team roles, multi-currency, AI drafting, CRM — and is each free, paid, or unbuilt? | M1, M2 | **PLAN.** Free keeps create/preview/issue under the existing 14-day + 10-invoice trial. Pro adds delivery, wider team roles, multi-currency, AI drafting and CRM. |
| D2 | Pricing shape: keep the recorded Pro price (₦12,000/month or ₦115,200/year), add a cheaper tier, or move to usage-based? If a cheaper tier exists, what does it cost? | M1, M2, pricing copy, Bachs plan config | **PLAN.** Keep the recorded Pro price and add a Starter tier that gates delivery only. |
| D3 | Is there a second paid tier, what is it called, and what does it gate relative to Pro? | M1, M2 | **DERIVED from D2.** "Starter" as a working label, gating delivery only; Pro keeps delivery plus wider team roles and the rest of D1. |
| D4 | What moves Invoicly off the free plan: a reliability breach, N returning paying customers, or both? | M8, and any paid-runtime decision | **PLAN.** Whichever comes first: a measured reliability breach (sign-in or the sweep) or N returning paying customers. N is unset and must not be invented. |
| D5 | Which NRS-accredited provider, through which production process, and how does WHT map into its payload? | M7 and any real adapter | **VISION.** Keep the labelled mock and make no provider contact until a provider and its process are named in writing. WHT stays gross at invoice level, shown as a payment-time deduction (provisional, Q-H). |
| D6 | Versioned corrections: does the public link always show the latest version, and is the buyer notified of a correction? | M3 | **VISION.** The link always shows the current version at the same URL, with a visible version marker; superseded versions stay retrievable to the workspace. The buyer is not emailed automatically; notification is an explicit action. |
| D7 | CRM depth: pipeline only, or pipeline plus contacts plus outbound sequences? | M6 | **DERIVED from M6.** Stage it: pipeline first, then contacts and an activity timeline on the existing client record, then outbound sequences last. The invoice stays the centre and no customer record is duplicated. |
| D8 | Which currencies beyond NGN, which live-rate source, what rounding rule, and in which currency are VAT and WHT computed? | M4 | **VISION.** NGN plus the two currencies the editor already offers (USD, GBP); one named live-rate source pulled at issue; NGN derived for reporting and tax only; VAT and WHT in the invoice's own currency; integer minor units with one documented rounding rule. |
| D9 | Which AI provider, what data leaves the server, what retention, and is auto-apply on or off by default? | M5 | **VISION.** Owner opt-in, off by default; drafts only (line items, prices, tax), never an issued document; server-side and rate-limited; the smallest provider that fits the free tier (Workers AI first); only the draft's own content is sent; nothing retained beyond the request. |

### Conflicts and gaps the answers must settle (not decided here)

1. **D1 vs D2/D3.** The plan's D1 default puts multi-currency, AI and CRM in
   Pro, while D2/D3 add a Starter tier that gates delivery only. If Starter
   exists, the author must say whether those three sit in Pro or stay ungated
   until D7–D9. Either way, no tier may be a rename of the same product
   (vision, *Cheap by default*).
2. **A second tier does not exist today.** The live model is one plan:
   `PRO_PLAN.id = "pro"` (`src/server/bachs-plans.ts:24`), granted through
   `public.grant_plan_entitlement`, with a free-text `plan` column
   (`supabase/migrations/20261127000000_account_entitlements.sql:49-54`).
   Adding a tier touches entitlement data, Bachs plan config, the plan panel
   and pricing copy; the migration must preserve existing Pro grants.
3. **D4's N is unset.** Do not write a number into code or copy before the
   author gives it.
4. **D5 and D8 are partly provider facts.** D5 waits on Q-H and a named
   provider; D8 waits on a named rate source. An author preference alone cannot
   close either. Today USD/GBP convert through a hardcoded
   `NGN_PER_CURRENCY` table (USD 1500, GBP 1900) in
   `src/features/invoices/components/invoice-details-sheet.tsx:130-135` — a
   static rate, not the live rate at issue the vision requires.
5. **D6 changes what the public link means.** The version trail must let a
   saved buyer copy and the live link be reconciled (vision, *Corrections*), so
   the version marker is required whatever the notification answer is.
6. **Honesty applies to the answers.** No pricing page or plan panel may state
   a limit or a tier until that limit is enforced and that tier exists (vision,
   *Honesty* and *Cheap by default*).

**M0 status.** Decision register recorded (this entry). Still open: the author's
answers to D1–D3, approval of the milestone order in `docs/strategy/PLAN.md`,
and the baseline metrics (current test count, sign-in CPU, sweep cost per tick).
No product code, schema, migration, pricing copy or tier change was made.

---

## 2026-12-04 — D1–D3 answered: Free / Starter / Pro, with honest gating

**Task ID:** `strategy-m1-entitlement-tiers` (M0 answers)

**Question.** The M0 register recorded D1–D9 as questions with defaults. The
author was asked for the three that gate the first product slice.

**Answer (author, 2026-12-04).** "From D1–D3 go with your defaults." The
register's defaults are therefore the decisions:

- **D1 — tier boundaries.** Free keeps create/preview/issue under the existing
  14-day + 10-invoice trial. Pro adds delivery, wider team roles,
  multi-currency, AI drafting and CRM.
- **D2 — pricing shape.** Keep the recorded Pro price (₦12,000/month or
  ₦115,200/year) and add a Starter tier that gates delivery only.
- **D3 — the second tier.** Called **Starter** (working label), gating delivery
  only; Pro keeps delivery plus wider team roles and the rest of D1.

**Resulting tier model.**

| Tier | Entry | Delivery | Wider team roles | Multi-currency, AI drafting, CRM |
| --- | --- | --- | --- | --- |
| Free | trial or lapsed | no | no | no |
| Starter | paid | yes | no | no |
| Pro | paid | yes | yes | reserved to Pro (see honesty note) |
| Internal | operator / CI | yes | yes | yes |

**Consequences recorded with the answer.**

- **Starter's price is still open.** D2's default fixes the shape, not the
  number, and the author has not given one. Starter is modelled in the
  entitlement layer but must not be offered in checkout or named with a price
  in pricing copy until the author sets it. This is a follow-up question, not a
  licence to invent a number.
- **Unbuilt Pro capabilities are reserved, not advertised.** The vision forbids
  stating a capability or a limit before it is enforced (*Honesty*, *Cheap by
  default*). Multi-currency, AI drafting and CRM may be reserved to Pro in the
  entitlement model, but no pricing page, plan panel or marketing copy may
  claim them until each ships. This follows the 2026-10-29 T5 precedent
  (unbuilt Growth features labelled, never sold).
- **"Wider team roles" means non-owner members.** Today the owner invites a
  read-only `viewer` through `POST /api/workspace/members` (roles are
  `owner` / `member` / `viewer`). Free and Starter workspaces become
  owner-only for invitations once the gate lands in M1; Pro keeps them.
- **Trial accounts are Free-tier for capability purposes.** The answer gives
  delivery to Starter and Pro, so a trial account can create, preview and issue
  but not deliver. M2 must state the upgrade prompt and decide any temporary
  trial access to delivery; that is an M2 UX decision, not a change to D1.
- **Existing Pro grants are preserved.** The live model is one plan
  (`PRO_PLAN.id = "pro"`); adding `starter` extends
  `account_entitlements.plan` and the grant path, and must not rewrite an
  existing row's plan or paid period.
- **Delivery enforcement is M2.** M1 ships the tier model and the one
  capability helper; M2 applies it to the public link, the emailed invoice and
  the hosted PDF.

**Still open:** D4–D9 (unchanged), the Starter price, approval of the milestone
order in `docs/strategy/PLAN.md`, and the baseline metrics. No product code,
schema, migration, pricing copy or tier change was made by this entry.

---

## 2026-12-04 — Prices set, P0–P7 approved, and the no-merge rule

**Task ID:** `strategy-m1-entitlement-tiers` (M0 close-out)

**Answers (author, 2026-12-04).**

- **Starter: ₦6,000/month.** Gates delivery — the public link, the emailed
  invoice and the hosted PDF — and nothing else.
- **Pro: ₦14,000/month.** Gates delivery, wider team roles, and the
  capabilities D1 reserved (multi-currency, AI drafting, CRM).
- **Plan:** "yes, let's plan from P0–P7" — the risk-adjusted order in
  `docs/strategy/PLAN.md` is approved.
- **Build rule:** the worktree is **never pushed to `main`** until every
  decision and every milestone (P0–P7) is built and tested. `feat/strategy`
  stays local; the `github` remote stays exactly `main` + `V2`.

**Consequences.**

- Pro's recorded ₦12,000/month and ₦115,200/year (2026-11-27) are **superseded**
  by ₦14,000/month. No paying users are known (Q-F), so no price migration is
  owed; any existing Pro grant keeps its paid period and is not rewritten.
- **Annual prices are not decided.** Applying the recorded 20% annual discount
  gives Starter ₦57,600/year and Pro ₦134,400/year; these are recorded as
  **provisional**, and no annual plan is offered until the author confirms.
- Pricing copy, the plan panel and the Bachs plan config must match the
  enforced tiers before any of these prices is shown (vision honesty).
- The session protocol's "merge each slice to `main` when green" (PLAN.md,
  written 2026-12-04) is **superseded for this build**: verify locally, merge
  once at the end, after the full P0–P7 run.
- `PLAN.md` now carries the P0–P7 execution plan, the entry gates and the
  no-merge rule.

**Still open:** D4–D9, annual pricing confirmation, and the M0 baseline metrics
(current test count, sign-in CPU, sweep cost per tick). No product code, schema
or migration was made by this entry.

---

## 2026-12-04 — M0 baseline captured (typecheck, tests, lint)

**Task ID:** `strategy-m0-decisions`

**What was measured** locally on `feat/strategy` at `db75a9e`, read-only:

- `pnpm typecheck` — clean.
- `pnpm test` — **179 files passed / 11 skipped** (190); **1650 tests passed /
  97 skipped** (1747); 27.4 s.
- `pnpm check` — **9 errors / 359 warnings**. The errors are pre-existing and
  unrelated to this docs work: seven files need formatting
  (`src/routes/api/-tenant-isolation.test.ts`,
  `src/routes/api/auth/-supabase-session.test.ts`,
  `src/routes/api/billing/checkout.ts`,
  `src/routes/api/invoice/public/-quote-accept.test.ts`,
  `src/routes/api/test/-fixtures.test.ts`,
  `src/server/bachs-live-parity.test.ts`,
  `src/server/reminder-send-budget.test.ts`) plus two `organizeImports` errors
  in `src/server/bachs-live-parity.test.ts` and
  `src/server/reminder-send-budget.test.ts`.
- Scheduler sweep budget — `REMINDER_SWEEP_DEFAULT_BATCH_SIZE = 8` and
  `REMINDER_SWEEP_DEFAULT_BUDGET_MS = 5000`
  (`src/server/reminder-sweep.ts`): ~8 workspaces, ~4 subrequests each
  (~42 subrequests plus bookkeeping) per tick.
- Migrations — 65 files under `supabase/migrations/`.
- Sign-in CPU — **not re-measured**; no production probe was run (AGENTS.md
  §13 requires approval). Historical figures stand: 131–146 ms edge sign-in
  and ~142 ms native scrypt (2026-11-01), ~0.7 s on the VPS-equivalent Node
  run.

**Finding.** `pnpm check` is **not green at baseline**, so the ledger's older
"exit 0 / 359 warnings" line no longer describes HEAD. The 9 errors arrived
with code commits after that entry, not with this docs work. They must be fixed
(or explicitly waived with evidence) before the final P0–P7 merge gate; do not
bury them in an unrelated milestone.

**Not changed:** no source file was formatted or edited, no auto-fix applied, no
production probe, no push.

---

## 2026-12-04 — M2 delivery-gate questions (defaults recorded, not answered)

**Task ID:** `strategy-m2-delivery-gate`

M1 ships the capability gate; M2 applies it to delivery. Three sub-questions the
plan left to M2, each recorded with the default an unattended lane would use.
The author may override any of them.

| ID | Question | Default if forced |
| --- | --- | --- |
| M2-1 | Do trial accounts get delivery? | **No** — a trial is Free-tier for capabilities (D1), so the first delivery attempt shows the upgrade prompt. |
| M2-2 | Is the public token minted at issue, or at first delivery? | **At first delivery** (or it already exists for a document delivered while entitled). A Free account cannot hand out a live page; an existing token is never revoked. |
| M2-3 | Do reminder or scheduled emails carry a public link for an account that cannot deliver? | **No** — a link-bearing email is delivery. The sweep and scheduled paths check the owner's `delivery` capability; a Free or lapsed account queues instead of sending. |

Compatibility: already-live public pages and inbound payment collection stay
reachable for every tier, including a lapsed one (2026-11-27/2026-12-01
decisions). The gate is on creating a *new* delivery, never on keeping an issued
document alive.

**Not changed:** no code; M2's lane is blocked on M1's capability gate.

---

## 2026-12-04 — D6 answered, the testing-branch rule, and lint cleared

**Task IDs:** `strategy-m3-versioned-corrections`, `strategy-m2-delivery-gate`

**D6 answer (author, 2026-12-04).** The live link shows the **latest** version;
a correction keeps the superseded version retrievable. Buyer notification is not
automatic. The **version marker** is approved and lands with M3 ("we can add
version marker after all that"). "We don't need to always use that" is read as:
latest-at-the-live-link is the default, not a rule that forces every correction
through one flow; M3 states the exact case in its prompt.

**Branch rule (author, 2026-12-04).** Never push `main` or `V2` directly. This
work integrates on a **testing branch** — `feat/strategy` serves that role
locally. Only after all cases and edge cases are tested does it merge to `main`,
slowly, slice by slice. `V2` stays untouched. A plain `git push` remains banned.

**Free-tier rule (author, 2026-12-04).** "Free tier must not be able to bypass
anything." M2 must prove that no route, scheduled job or link-bearing email
bypasses the delivery gate; a UI-only gate is not acceptable.

**Lint cleared.** The 9 pre-existing biome errors (7 files needing formatting,
2 `organizeImports`) are fixed in `e2123c5`. `pnpm check` now exits 0 with
**0 errors / 359 warnings**; `pnpm typecheck` is clean; `pnpm test` is 1650
passed / 97 skipped. No behaviour change; unrelated files only.

**Still open:** D4, D5, D7, D8, D9, annual prices, and the M2-1..M2-3
confirmation.

---

## 2026-12-04 — M1 integrated: the Free/Starter/Pro capability gate

**Task ID:** `strategy-m1-entitlement-tiers`

**Result.** M1 was implemented in its own worktree/session, rebased onto the
testing branch and fast-forwarded at `828b8ea`. No push, no merge to `main`.

- One capability source: `PlanId`, `Capability`, `PLAN_PRICES_NGN`,
  `resolvePlanId`, `capabilitiesFor`, `hasCapability` in
  `src/lib/entitlement.ts`. Free/unknown fails closed; trial and lapsed resolve
  to Free; `internal` keeps everything.
- One server gate: `requireCapability` in `src/server/entitlement-gate.ts`, with
  a typed `CAPABILITY_REQUIRED` error and audit logging.
- Team roles gated on `POST /api/workspace/members` only; `GET` stays open; the
  owner check stays first; existing memberships are untouched.
- Plan panel and pricing show one monthly Pro at ₦14,000; no annual toggle, no
  Starter/Growth claim, no unbuilt multi-currency/AI/CRM claim.
- Migration `20261204000000_account_entitlement_tiers.sql` constrains `plan` to
  `null | free | starter | pro` behind an inspect-first guard. **Not applied**;
  applying it remains an operator step. A `begin; … rollback;` probe confirmed
  the accept/reject behaviour with no row changes (119 rows unchanged).
- Checks: typecheck clean; **1679 passed / 97 skipped**; `pnpm check` exits 0
  with **0 errors / 359 warnings**.

**Deviations accepted.**

- `bachs-plans.ts`, the checkout route and the pricing component changed so the
  decided ₦14,000 monthly price and "no annual offer" are true. Annual checkout
  now returns 400 instead of selling the provisional ₦134,400. `PRO_PLAN.annual`
  is updated to the provisional figure for legacy parsing only.
- **Starter is modelled and priced (₦6,000) but not sold.** Its only difference
  is delivery, which M2 has not enforced yet; selling it earlier would state a
  capability before it is enforced (vision honesty). It goes on sale when M2's
  gate is green.
- No delivery surface was touched.

**M2 caveat (must be solved).** `getMyEntitlement` reads through the RLS client,
which exposes only the caller's own row. A member sending an invoice on a Pro
workspace will fail closed unless M2 reads the **workspace owner's** entitlement
through a server-scoped path (never the request body). M2 must test a member of
a Pro workspace (allowed) and a member of a Free workspace (denied).

---

## 2026-12-04 — "Proceed as normal": M2 defaults stand; M4 prepped

**Author (2026-12-04):** "proceed as normal". No override was given, so:

- **M2-1..M2-3 stand as recorded** — trials do not deliver; the public token is
  minted at first delivery; reminder and scheduled email queue for a
  non-delivering owner.
- **M2 proceeds** alongside M3, reusing M1's gate and solving the
  member/owner entitlement read.

**M4 prepped, not started.** `prompts/strategy-m4-multi-currency.md` is written
from the D8 defaults: NGN + USD + GBP; a live rate captured at issue from one
named free-tier source; NGN derived for reporting and tax only; VAT/WHT in the
invoice's own currency; and the static `NGN_PER_CURRENCY` table (USD 1500 /
GBP 1900, `invoice-details-sheet.tsx:130-135`) removed. W3 runs M4 alone. If no
free-tier rate source fits, M4 stops and asks rather than adding a billed
dependency.

**Still open:** D8 rate source (confirm before M4 starts), D4, D5, D7, D9, and
annual prices.

---

## 2026-12-04 — M3 integrated (data layer): versioned corrections and grace delete

**Task ID:** `strategy-m3-versioned-corrections`

**Result.** M3 was implemented in its own worktree/session, rebased onto the
testing branch and fast-forwarded at `3bf67b4`. No push, no merge to `main`.

- **Version trail.** `public.invoice_versions` (immutable, `unique (invoice_id,
  version)`, workspace RLS, SELECT-only to authenticated) plus
  `invoices.current_version` and `invoices.corrected_at`.
- **One correction RPC.** `public.correct_invoice(uuid, text, jsonb)` —
  `SECURITY DEFINER`, membership-checked, `SELECT … FOR UPDATE`: it
  materialises the locked row as version N (money copied verbatim), applies a
  whitelisted edit, appends N+1, and bumps the counter. Number, currency,
  document type, tenant and customer link are not writable.
- **Public marker.** `public_invoice_by_token` now returns only
  `current_version` and `corrected_at`; `src/routes/i.$token.tsx` shows
  "Version N / Revised". Superseded documents never reach the public route.
- **Grace delete.** `public.grace_delete_invoice(uuid)` — issued + zero
  `invoice_delivery_events` + no payment + inside
  `app.invoice_grace_delete_window()` (`interval '24 hours'`); stable refusal
  codes otherwise. Audit rows are never deleted. Draft/cancel keep the existing
  path.
- **Checks:** typecheck clean; **1714 passed / 97 skipped**; `pnpm check` exit 0,
  **0 errors / 359 warnings**. Migration contract (11 tests) covers schema, RLS
  posture, immutability, both guard flags, window parity, both RPCs, the public
  projection and the reversible down.

**Gap recorded — the correction UI is not built.** There is no operator-facing
control to call `correct_invoice` yet, so the feature is not reachable from the
product despite the data layer and public marker. The M3 lane deliberately left
the details sheet alone because its autosave path is large and M2 is editing the
same file for share controls. This becomes **M3b** and runs *after* M2
integrates, to avoid the collision.

**Not applied:** the migration remains an operator step. RLS was verified by
contract assertions, not by executing DDL against a live database.

---

## 2026-12-04 — M2 integrated: the delivery gate, and the dead-end it caught

**Task ID:** `strategy-m2-delivery-gate`

**Result.** M2 was implemented in its own worktree/session, rebased onto M3 and
fast-forwarded at `1f726b6`; `main` (found advanced to `77ba186`, worker perf)
was then merged into the testing branch at `d3ea1d3`. No push, no merge to
`main`.

- Every delivery surface is gated server-side with M1's `requireCapability`:
  `POST /api/invoice/send/:id` (after the session-scoped load, before the B2
  customer gate and the Resend call), `dispatchScheduledInvoiceEmails`, the
  reminder sweep, and the manual reminder drain (events stay `queued`). Share
  controls reflect the gate. Public page/API/token download are untouched and
  keep serving at every tier.
- **Member/owner read solved:** `src/server/delivery-gate.ts` resolves
  `workspaces.owner_id` server-side and reads the owner's entitlement with the
  service client. `GET /api/entitlement/delivery` gives the UI the workspace
  decision, so a Pro member no longer sees the upgrade notice. M2-1..M2-3
  defaults stand.
- **M2-2:** the token is minted at first delivery; a reversible migration drops
  the `NOT NULL` on `invoices.token`.

**Defect caught in review and fixed before landing.** `markInvoiceSent` recorded
an off-app send (issued, `delivered_at`) **with no token**; `mintInvoiceToken`
then refused because the row was issued, so the send route answered **409
forever** — even after upgrading. Fixed with a sanctioned issued-row mint,
`public.mint_invoice_token(uuid)` (`SECURITY DEFINER`, membership-checked,
`FOR UPDATE`, SQL capability check `app.owner_has_delivery`, idempotent) writing
through M3's transaction-local `invoicly.invoice_correction` passthrough.
`markInvoiceSent` mints for a delivery-capable owner and records without a link
for a Free owner; the send route mints an issued token-less row after upgrade.
The browser-reachable direct-write fast path was removed (it was a bypass).
Refusals are typed (`CAPABILITY_REQUIRED` / `TOKEN_MINT_FAILED` /
`TOKEN_MINT_UNAVAILABLE`), never silent.

**Checks (integration branch):** typecheck clean; **1743 passed / 97 skipped**;
`pnpm check` exit 0, **0 errors / 359 warnings**. Migrations `…001` (M3) and
`…002` (M2) remain **unapplied** and must apply in that order.

**Deviations accepted.** Recurring generation creates drafts only (no email, no
token; its scheduled send is gated), so it is not itself gated. `pnpm build` ran
only to regenerate `src/routeTree.gen.ts`, not to deploy.

**Note.** The main worktree was found checked out on `main`; it was left intact
and `main` was merged into the testing branch. `feat/strategy` was never pushed.

---

## 2026-12-04 — M3b integrated: the operator correction UI

**Task ID:** `strategy-m3b-correction-ui`

**Result.** M3b was implemented in its own worktree/session and fast-forwarded
at `04a2784`. No push, no merge to `main`.

- New components: `correct-invoice-dialog.tsx`, `invoice-version-history.tsx`,
  `grace-delete-invoice-control.tsx`, `correction-copy.ts`, each with tests.
- `invoice-details-sheet.tsx` gained a **+45-line mount** after the status/share
  grid; M2's share controls and `useWorkspaceDeliveryCapability` are untouched,
  and M4's currency/rate region is far away.
- The dialog edits **non-money fields only** (customer name, PO number, issue
  and due dates, payment details/link, internal notes) and always requires a
  reason; no buyer email, no client-side money math. Version history reads
  newest-first under workspace RLS; the actor shows as "Operator"/"System",
  never a raw user id.
- Grace-delete eligibility mirrors the server rule as far as the client can; the
  RPC remains the enforcement and its stable codes are translated, never shown
  raw.
- Checks: typecheck clean; **1775 passed / 97 skipped**; `pnpm check` 0 errors /
  359 warnings.

**Unverified:** no headless-browser run at 320/375/414/768; accessibility and
responsiveness were covered by jsdom contract tests only. M3 is now reachable
from the product.

---

## 2026-12-04 — M4 integrated: per-invoice currency and a live rate at issue

**Task ID:** `strategy-m4-multi-currency`

**Rate source (no stop-and-ask needed).** `fawazahmed0/currency-api`, served as
static JSON from jsDelivr (`…/v1/currencies/usd.json` → `usd.ngn`): free, no API
key, no rate limits, no billing; dataset under CC0 1.0. A live probe returned
`usd.ngn ≈ 1358.43` and `gbp.ngn ≈ 1760.92`; tests inject `fetch` and never dial
it. One extra subrequest per foreign-currency issue; NGN invoices make none.

**What shipped.**

- Migration `20261204000003_invoice_currency_rate.sql` adds
  `exchange_rate numeric(20,6)` (NGN per major unit), `exchange_rate_source`,
  `exchange_rate_captured_at` and a `> 0` check — additive and reversible,
  **not applied**. The columns join the C2/C3 issued-invoice immutable list.
- The TS authority is the integer `ngnPerUnitMicro`; all derivation is `BigInt`,
  rounding half away from zero once. The compliance snapshot now carries
  `currency`.
- The rate is captured at issue in `createDraft`, `convertQuoteToInvoice`,
  `updateStatus`, `markInvoiceSent` and `recordDeliveryEvent`; an issued row is
  **never** re-priced from today's rate. Failure raises
  `EXCHANGE_RATE_UNAVAILABLE` and blocks issuance.
- The static `NGN_PER_CURRENCY` table and `convertAmount` are gone from
  production code; only the guard tests name them.
- Checks: typecheck clean; **1803 passed / 97 skipped**; `pnpm check` 0 errors /
  **360 warnings** (one new warning in `src/server/data/invoices.ts` from the new
  code; no errors).

**Unverified / follow-ups.** The live `begin; … rollback;` probe was not run (no
local Postgres; the linked project was left untouched). Wiring the NGN lens into
`revenue-reporting.ts` is a follow-up — the lens ships on the invoice list
summary. `importCsv` captures no live rate for historical rows (deliberate).

**Wave status:** M1, M2, M3, M3b and M4 are integrated on the testing branch.
Next per the plan: W4 = M5 (AI drafting, needs D9) + M6 (CRM, needs D7).

---

## 2026-12-04 — W4 opened: M5 + M6a on the D9/D7 defaults

**Author (2026-12-04):** "go". So the recorded defaults are the operating
decisions:

- **D9 (AI drafting):** Workers AI, server-side only, smallest suitable model;
  per-workspace owner opt-in **off by default**; drafts only, never an issued
  document; every suggestion labelled and individually undoable; rate-limited
  with graceful degradation. **Stop-and-ask** if Workers AI needs billing or
  setup, and no billed provider may be added.
- **D7 (CRM depth):** staged — the first slice is a **lightweight pipeline**
  (opportunity stages → convert a won opportunity to a proforma/invoice through
  the existing quote path, reusing `clients`). Contacts/timeline/sequences are
  later slices.

Both lanes are open in their own worktrees/sessions. Prompt trails:
`prompts/strategy-m5-ai-drafting.md`, `prompts/strategy-m6a-pipeline.md`.

**Still open:** D4, D5 (+ Q-H), annual prices.

---

## 2026-12-05 — M5 integrated: AI drafting behind an owner opt-in

**Task ID:** `strategy-m5-ai-drafting`

**Result.** Implemented in its own worktree/session, rebased and fast-forwarded
at `21b7175`. No push, no merge to `main`.

- Model `@cf/meta/llama-3.2-1b-instruct` (smallest on the Workers AI free
  allowance), read from the `AI` binding; **no billing enabled** and **no live AI
  call was made**, so draft quality and Neurons-per-draft are unverified.
- `src/server/ai/drafting.ts` refuses non-drafts with `AI_DRAFT_ISSUED`; a strict
  zod parse discards invalid items and strips unknown keys, so totals, numbering
  and compliance values **cannot survive** the parse. Provider failure, missing
  binding and allowance exhaustion collapse to one typed
  `AI_DRAFTING_UNAVAILABLE`.
- `src/server/ai/gate.ts` reuses M1's `requireCapability` for the Pro
  `ai_drafting` capability; `opt-in.ts` is owner-scoped and **default off**.
- Routes `POST /api/ai/draft` and `GET|POST /api/ai/opt-in`; the UI panel renders
  only when opted in and labels each suggestion (`AI · provider · model · time`)
  with per-item add/undo.
- Migration `20261204000004_ai_drafting_optin.sql` adds
  `workspaces.ai_drafting_opt_in boolean not null default false` — reversible,
  **not applied**.
- Checks: typecheck clean; **1834 passed / 97 skipped**; `pnpm check` 0 errors /
  360 warnings; `pnpm build` green; `wrangler types` emits `AI: Ai`.

**Note.** The binding is inert until an operator deploys; M5 ran alongside M6a,
so the integrator regenerates `src/routeTree.gen.ts` once after both land.

---

## 2026-12-05 — M6a integrated: the CRM pipeline (first slice)

**Task ID:** `strategy-m6a-pipeline`

**Result.** Implemented in its own worktree/session, rebased cleanly onto M5 and
fast-forwarded at `9a267bf`. No push, no merge to `main`.

- Migration `20261204000005_pipeline.sql`: workspace-scoped `pipeline_stages`
  and `opportunities`; seeded stages `Lead → Contacted → Quoted → Won → Lost`;
  RLS member-select, owner|member insert/update, **no delete policy**; composite
  `WITH CHECK` guards that `client_id` and `stage_id` belong to the same
  workspace; five audit actions; reversible down. **Not applied.**
- Reuses the ONE append-only `invoice_audit_log` with
  `resource_type = opportunity`, not a second ledger.
- **Won → pro-forma draft** through the existing `autosaveDraft` quote path,
  linked to the same `clients.id`; idempotent via `converted_invoice_id`. No new
  money path, no money-math change, no email.
- Board at `src/components/pipeline/` plus `/pipeline` routes and a nav entry;
  stage moves use a keyboard-accessible selector (drag-and-drop deferred).
- Per board render: 3 reads; client names reuse the dashboard's cached query.
- Checks: typecheck clean; **1855 passed / 97 skipped**; `pnpm check` 0 errors /
  360 warnings; `pnpm build` green; `routeTree.gen.ts` carries both M5 and M6a.

**Deviations / unverified:** UI lives in `src/components/pipeline/` per repo
convention; drag-and-drop and stage editing deferred; real Postgres RLS is
verified by contract tests only (migration not applied); no browser run.

**Wave status:** W4 complete. Remaining: **M7** (real NRS — needs D5 + Q-H),
**M8** (paid-runtime trigger — needs D4), the annual prices, and the final full
verification before any merge to `main`.

---

## 2026-12-05 — D4, D5, annual pricing, live testing; and the pre-merge audit

**Author answers (2026-12-05).**

- **D4 / M8 — stay on the free plan.** "Can't move off the free plan yet, we need
  to work with it." So no paid runtime: M8 becomes enforce the hard,
  platform-derived automation ceiling and keep working inside the free tier. The
  paid-runtime trigger is deferred; revisit only on a measured reliability
  breach. No plan upgrade, no billing.
- **Annual pricing — confirmed, monthly stays an option.** ₦57,600 Starter /
  ₦134,400 Pro per year (20% off), with **monthly and annual both purchasable**.
  Since M2 is now enforced, **Starter goes on sale** (monthly ₦6,000 / annual
  ₦57,600); Pro monthly ₦14,000 / annual ₦134,400. This supersedes the M1
  "monthly only, annual refused" behaviour.
- **D5 / M7 — real NRS, mock no longer acceptable as a stand-in.** Path recorded
  in `docs/e-invoicing/NRS-INTEGRATION-PATH.md`: choose (a) SI + licensed APP
  partner, or (b) SI accreditation via `mbs.gov.ng`; obtain sandbox→production
  credentials; build the real UBL/CSID/OAuth adapter; answer the §9 provider
  questions incl. Q-H. A real submission is unverified until credentials exist
  and must be labelled as such.
- **Verification — the live Supabase only.** Test against the linked instance,
  then delete every test user and test field created. Migrations must be fixed
  first (below), then applied to the live project.

**Pre-merge audit (independent, read-only) returned FAIL** on the diff
`main...feat/strategy`, with two high findings that must be fixed before the
migrations are applied:

1. **HIGH — viewer can call the new definer RPCs.** `correct_invoice`,
   `grace_delete_invoice` and `mint_invoice_token` authorize with
   `app.is_workspace_member` only, which ignores role; they are granted to
   `authenticated`, so a read-only `viewer` can rewrite or delete an issued
   invoice and mint a public link. Fix: require role `owner|member` inside each
   definer function and mirror it in the TS callers.
2. **HIGH — quote conversion bypasses the delivery gate.** `convertQuoteToInvoice`
   and `convertProformaToInvoice` insert a fresh `token` and `delivered_at` with
   no delivery capability check, so a Free owner's accepted quote yields a live
   delivery link. Fix: gate on the owner's capability (or route the mint through
   `mint_invoice_token`).

Medium/low: a reminder email links to `/i/` when an issued invoice has no token
(regression from token-at-delivery); the delivery upgrade notice advertises a
Starter price that is not purchasable (resolved by the pricing slice); the `crm`
capability is reserved but the pipeline is ungated; `markInvoiceSent` swallows
all mint errors.

**Plan:** fix 1–2 (and the medium/low items) in a hardening slice, sell Starter +
annual in a pricing slice, then apply the six migrations to the live project and
run the live RLS/e2e checks — including a `viewer` denial probe — before any
merge to `main`.

**Not changed:** no migration applied yet; `main` untouched; remote exactly
`main` + `V2`.

---

## 2026-12-05 — P1 and H1 integrated: Starter + annual on sale, audit holes closed

**Task IDs:** `strategy-p1-starter-annual`, `strategy-h1-hardening`

**P1** (`db5a40c`). Starter and Pro are each purchasable monthly and annually
from one catalog in `src/lib/entitlement.ts` (`PLAN_CATALOG`: Starter
₦6,000 / ₦57,600; Pro ₦14,000 / ₦134,400). Checkout validates the
`(plan, period)` pair; the Bachs webhook grants the **purchased** plan; the
charge amount must equal the catalog price. Pricing and the plan panel show both
tiers with a monthly/annual toggle; the delivery upgrade notice links to a
purchasable tier. No migration was needed; existing grants and
`grant_plan_entitlement` are untouched. 1869 tests, 0 errors.

**H1** (`5b93c4c`). The pre-merge audit's holes are closed:

1. `app.can_write_workspace(uuid)` (owner | member) now gates `correct_invoice`,
   `grace_delete_invoice` and `mint_invoice_token`; a viewer gets
   `42501 ROLE_FORBIDDEN`. The TS callers mirror it and the details sheet hides
   the correction/delete controls for a viewer.
2. Quote/proforma conversion no longer mints a token for a non-delivering owner:
   `convertQuoteToInvoice` inserts `token: null`;
   `convertProformaToInvoice` routes the mint through `mint_invoice_token`.
3. A reminder for a token-less invoice omits the `/i/` link and shows payment
   instructions instead.
4. `markInvoiceSent` catches only the capability refusal; other mint failures are
   logged and rethrown.
5. **`crm` was removed from the capability list** (H1's chosen option, over
   gating the pipeline) because a server-side gate would break the
   browser-boundary rule or deny the members M6a's RLS admits. **Consequence:**
   the M6a pipeline ships **ungated**, which contradicts D1 ("Pro adds … CRM").
   Recorded as a follow-up: gate the pipeline to Pro with the same
   owner-capability read the delivery gate uses, **or** accept CRM as a
   free-tier surface and amend D1.

**Combined branch:** typecheck clean; **1883 passed / 97 skipped**; `pnpm check`
exit 0, **0 errors / 360 warnings**. Migrations `…000`–`…005` remain unapplied.

**Next:** apply the six migrations to the live Supabase (author-approved
2026-12-05), run the live RLS checks including a viewer-denial probe, delete the
test users/fields, then build the model-gaps and real-NRS-adapter slices.

---

## 2026-12-05 — NRS/MBS integration enquiry sent (real path started)

**Answer (author, 2026-12-05).** Invoicly has **no CAC RC number**, so the
`mbs.gov.ng/register` self-signup (which requires an RC number) is closed, and
the author chose the **free email alternative**.

**Action.** Sent an email to **`support@mbs.gov.ng`** from
**`Invoicly <support@invoicly.cv>`** (replies to `roxam01@gmail.com`) via Resend,
id `01a24854-52ef-768e-8534-177ad6b97ea2`, asking the six integration questions:
sandbox API access for an SI; how an SI integrates via the **default MBS APP**;
the sandbox→production switch; how `business_id`/`service_id` are provisioned and
who does device/key registration; UBL 2.1 B2B/B2C required fields and whether
**WHT** is a separate amount or a single net payable; and self-service onboarding
of taxpayers at volume.

**Consequences.** The real NRS adapter cannot be built past the contract until
credentials/sandbox access arrive; until then a real submission is unverified and
labelled. The account/assessment route stays open only if an RC number is
obtained later. Recorded in `docs/e-invoicing/NRS-INTEGRATION-PATH.md`.

**Awaiting:** the MBS/NRS reply. **Still open:** apply the migrations to the live
Supabase (author-approved) and run verification.

---

## 2026-12-06 — Local migration verification passed; stack thrown away

**Task ID:** `strategy-m0-decisions` (verification)

**Author instruction (2026-12-05/06).** "do the migration but don't touch live …
free it … run it and throwaway afterwards."

**What was done.** A **local** Supabase stack
(`supabase start -x <all services except db>`) applied every migration,
including the six `20261204000000`–`20261204000005`. Verified against the
**local** Postgres only (the linked project was never contacted):

- Tables `invoice_versions`, `pipeline_stages`, `opportunities` exist.
- `invoices` gained `current_version`, `corrected_at`, `exchange_rate`,
  `exchange_rate_source`, `exchange_rate_captured_at`.
- `workspaces.ai_drafting_opt_in` exists; `account_entitlements_plan_known`
  check exists.
- Functions `can_write_workspace`, `correct_invoice`, `grace_delete_invoice`,
  `mint_invoice_token`, `owner_has_delivery` exist.
- **Role probe (the H1 fix):** with a simulated **viewer** JWT,
  `app.can_write_workspace` returns **false**; with the **owner** JWT, **true**.
- The fixture rows were deleted, and the stack was **stopped and thrown away**
  (containers/volumes/images removed; ~3.8 GB reclaimed).

**Live:** untouched — `supabase migration list --linked` still shows all six as
unapplied. The live backup remains at `/tmp/opencode/live-backup/`.

**Note.** The first attempt failed with `SQLSTATE 53100` (disk full); pruning
unused Docker images fixed it. `/` runs near capacity, so future local stacks
need headroom.

**Next on the goal:** G1 (model gaps) + G2 (pipeline Pro gate), then M8, then M7
when NRS credentials arrive.

---

## 2026-12-06 — G2 integrated: the pipeline is Pro again (H1 `crm` follow-up closed)

**Task ID:** `strategy-g2-pipeline-gate`

**Result.** Integrated at `af32a3e`. `crm` is a Pro capability again and is
enforced **server-side** by the new `requireWorkspaceCapability`
(`src/server/capability-gate.ts`), which resolves the **workspace owner** and
reads that owner's entitlement through the server-scoped client — exactly the
delivery/AI gate pattern. New server routes `/api/pipeline/board` and
`/api/pipeline/opportunities` gate before touching the data layer; the UI reads
the decision from `/api/entitlement/capabilities` and shows an honest upgrade
state. **A member of a Pro workspace is allowed** (the case H1 could not serve),
Free/Starter is refused. The browser-boundary and tenant-isolation coverage
guards stay green.

Checks: typecheck clean; **1913 passed / 97 skipped**; `pnpm check` 0 errors.
No migration, no money change.

**Note.** One intermediate run showed 2 CPU-timeout flakes in
`email-verification.test.ts`; it passes in isolation and on re-run (environmental,
not this change).

**Audit wave 1 (2026-12-06).** Read-only reviewers are running. The code review
found no critical; HIGH: the M4 rate is not captured on the scheduled-dispatch
and deposit-proforma issue paths (`invoice-mailer.ts`, `invoices.ts`), plus
medium idempotency/starvation/N+1/unbounded-board items. The accessibility
review found no critical; HIGH: focus-outline and primary-button/status/link
contrast, unlabelled pipeline fields, a delivery-capability error rendered as an
upgrade prompt, and an off-canvas sidebar still in the tab order. Fixes will
land in a review-fix slice after the security and database reviewers report.

---

## 2026-12-06 — Full-app audit (4 reviewers): findings and the fix wave

**Task ID:** audit wave 1 / W7.

Four independent read-only reviewers ran on `main...feat/strategy` — code,
security/tenancy, database/RLS, accessibility. **No critical** in any; the branch
is green (typecheck, ~1934 tests, 0 lint errors). Findings, fixed in W7:

**High**

- **H-1 (code):** the M4 rate is not captured on the **scheduled-dispatch**
  (`invoice-mailer.ts`) and **deposit-proforma** (`invoices.ts`) issue paths → an
  issued invoice with `exchange_rate = NULL` (amounts correct; reporting broken).
- **H-2 (db):** the trial/read-only write guard is **not attached** to
  `pipeline_stages`/`opportunities`; a lapsed or over-ceiling owner can still
  write the board via PostgREST (the UI gate is not enforcement).
- **H-3 (security):** `workspaces_update` RLS admits `member`, so a member can
  `PATCH owner_id` to themselves and write owner-only columns (incl.
  `ai_drafting_opt_in`). Latent until a `member` row exists, but the schema
  supports it.
- **H-4 (a11y):** focus outline ~1.7:1 and primary-button label ~3.86:1; status
  pills and brand links below 4.5:1; pipeline opportunity fields unlabelled; a
  failed delivery-capability read shows an upgrade prompt; the off-canvas
  sidebar stays in the tab order.

**Medium**

- Code M-1: send idempotency key uses a mutated `updated_at` → retry can
  double-email. M-2: scheduled dispatch has no ordering and skips
  non-delivering owners → starvation. M-3: bulk cleanup N+1. M-4: pipeline
  board unbounded.
- Security M-1: no rate limit on invoice send or the public page/download.
- Security/db M-2: the pipeline service-role tenancy claim is false;
  `owner_id`/`converted_invoice_id` are not pinned in `WITH CHECK`.
- DB M-1: `invoice_versions` is not TRUNCATE-protected while `service_role`
  holds TRUNCATE.
- A11y M: `--hm-ink-3` 4.47:1; `text-warn` 3.52:1; disabled controls
  unexplained; truncation without recovery; missing `h2` on `/pricing`;
  `/pipeline` absent from the e2e route sweep.

**Low (backlog):** unused exchange-rate cache; duplicated owner-resolution;
generic capability copy; AI rate-limit header/window; correction can't blank a
name; stale comments; the admin Supabase client is a module singleton
(AGENTS §10); public quote-accept token shape; issued PDF regenerated per
request rather than stored (AGENTS §9 deviation); AI sends the buyer name;
`workers_dev: true`; missing FK index; redundant index; seed trigger not
revoked; `mint_invoice_token` can return a revoked token.

**Action:** W7 fixes all High + Medium in three lanes (db/security, app
correctness + rate limits, accessibility/UI), then a re-audit. Low items are
backlogged, not silently dropped.

### W7 done (2026-12-06)

- **F1 — db/security** (`118186d`): new `20261206000001_audit_hardening.sql` —
  account read-only guard triggers on `pipeline_stages`/`opportunities` (H-2);
  a `workspaces` trigger blocking `owner_id` changes by a non-owner and fencing
  `ai_drafting_opt_in` (H-3, kept member settings-save working); `opportunities`
  `WITH CHECK` now pins `owner_id`/`converted_invoice_id`; `invoice_versions`
  TRUNCATE revoked from `service_role` + a statement guard (DB M-1); FK index;
  seed-trigger revoke; `mint_invoice_token` never returns a revoked token.
- **F3 — accessibility/UI** (`9c72090`): focus outline → opaque `--hm-focus`;
  primary buttons → `bg-brand-hi` (4.99:1) across 22 files; status pills and
  brand links darkened to ≥4.5:1; pipeline fields labelled; a failed
  delivery-capability read now shows "Could not check your plan — Retry"; the
  off-canvas sidebar is `inert`; truncation tooltips, `h2` on `/pricing`,
  `/pipeline` in the e2e sweep, 44px toggle + `aria-live` price, dialog
  `aria-describedby`, AI notice `role="status"`. WCAG-ratio guard tests added.
- **F2 — app correctness + rate limits** (`7327dc1`, `23b967f`): the rate is
  captured on scheduled dispatch and the deposit-proforma path (H-1);
  idempotency key now on `finalizedAt ?? createdAt`; dispatch orders by
  `scheduled_at,id` and parks non-deliverable rows; bulk cleanup batched;
  pipeline board capped 200/stage; DB-backed rate limits on send, public page
  and PDF download; a revoked token is treated as absent (fresh mint); low
  cleanups.
- **Combined:** typecheck clean; **1996 passed / 97 skipped**; `pnpm check`
  0 errors / 360 warnings. Migrations not applied; nothing pushed.
- **Noted:** F3 changed locked design tokens (`--hm-focus`, status tokens,
  `--hm-ink-3`, new `--hm-accent-on-soft`). `design.md` is not in the repo, so
  this is a deliberate token change to reconcile with the design source.
- **Next:** re-audit with the same four reviewers.

---

## 2026-12-06 — Re-audit: W7 fixes hold; follow-ups opened as F4

Four independent reviewers re-checked W7. **No blocker; the independent auditor
returned PASS** (typecheck clean, 1996 tests, 0 lint errors). Confirmed fixed:
H-1 rate capture, M-1 idempotency, M-2 dispatch order/parking, M-3/M-4, the rate
limits (DB-backed, pre-provider, fail-closed), revoked-token handling, the F1
migration's correctness, and F3's contrast/labels/error-state/inert. DB, security
and a11y re-checks independently recomputed the ratios and read the SQL.

**Follow-ups opened as F4:**

- **DB H-1 / Security M-2:** the `opportunities` `WITH CHECK` pins are inert for
  `service_role` (BYPASSRLS) → add a `BEFORE INSERT/UPDATE` tenant-pin trigger.
- **DB M-1:** workspace creation can abort for an owner whose entitlement row is
  already lapsed → explicit `invoicly.workspace_seed` exemption.
- **DB M-2:** missing FK indexes `opportunities(client_id)`, `(stage_id)`.
- **Security L1:** the new truncate function is executable by PUBLIC → revoke.
- **Auditor:** `mintInvoiceToken` should treat an RPC-returned revoked token as a
  failure (so the app never emails a revoked link if the RPC is stale);
  `parkScheduledRow` null-`schedule_version` guard; two doc/comment fixes.
- **A11y HIGH:** the on-soft brand-link fix was incomplete — dropdown/select
  focus rows, the invoice sheet, list-row, plan-badge and two settings pages
  still fail; also `.hm-pill--accent`/`.hm-side-item--active`.
- **A11y MEDIUM:** `--hm-ink-3` fails on `paper-3`/`paper-4`; the contrast guard
  lacks dark/marketing coverage.
- **Expected, not a defect:** H-2/H-3 remain live in the database until an
  operator applies the migrations. **Not applied.**

**F4 (F4a db/server, F4b a11y) is running; then a final confirmation pass.**

### F4 done (2026-12-06)

- **F4a (`7888074`):** new `20261206000002_audit_hardening_followup.sql` — an
  every-role `opportunities_tenancy_guard` trigger (the RLS pins are inert for
  `service_role`), the explicit `invoicly.workspace_seed` exemption in
  `app.assert_account_can_write`, the two missing FK indexes, and the
  truncate-function revoke; plus `mintInvoiceToken` refuses a stale revoked
  token and `parkScheduledRow` handles the null-version case; false-precedent
  comment corrected.
- **F4b (`b6fbef7`):** finished the on-soft brand-link fix everywhere it was
  still sub-4.5:1 (dropdown/select focus rows, invoice sheet, list-row,
  plan-badge, compliance/security settings, avatar initials, badges, active
  sidebar, accent pill); darkened marketing `--hm-ink-3`; extended the contrast
  guard to dark/marketing.
- **Combined:** typecheck clean; **2019 passed / 97 skipped**; `pnpm check`
  0 errors. Not applied; nothing pushed.
- **Noted:** `design.md` (AI-local, not in the repo) still states the old ink
  token — reconcile separately.

---

## 2026-12-06 — NRS/MBS off the live line; tax untouched; gradual merge begins

**Author instruction (2026-12-06).** Start the gradual merge to `main`, but strip
everything NRS/MBS from the live site until it is completed — that work should
exist only on `V2`. And **nothing on the live site may say "MOCK"** (bad for
clients).

**Scope decided after code inspection.** The flag gates **only** the
e-invoicing/NRS **mock** surfaces and hides them by default:
the `MockSandboxNotice` + NRS copy in `settings.compliance`, the mock-sandbox
submission UI / "MOCK SANDBOX" badges / mock IRN lines in the invoice sheet, the
mock IRN/QR in the PDF and email, the submission API routes, and the
`einvoice_submissions` scheduler job. **Kept fully working:** the VAT/WHT engine,
invoice tax validation on save, Tax settings + Business identity (TIN) + WHT in
`settings.compliance`, the `/compliance` dashboard, discount modes, and the
accountant/Rev360 exports. (`settings.compliance` and `/compliance` remain
reachable — an early brief that hid the whole page was corrected.)

**New NRS work stays off `main`:** G1 (`dc26cf8`, the UBL mapping + party/product
columns) and the NRS docs are excluded from the main-line merge; NRS development
continues on `V2`.

**Deploy:** merging to `main` does **not** auto-deploy (`docs/cloudflare-setup.md`
— deploy is manual `wrangler deploy`, no git trigger). Live changes only on an
explicit deploy.

**Lane:** `l1-live-safe-nrs` implements the default-off flag with a test that
proves (a) no `MOCK` substring renders by default and (b) tax settings/VAT/WHT
remain functional.
