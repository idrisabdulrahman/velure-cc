# Invoicly strategy build-out plan

How to carry the approved vision in `STRATEGY.md` from a document to shipped
work. The vision is the acceptance policy; this plan is the sequence. Governance
is `AGENTS.md` and it wins over this file.

Status: approved by the author 2026-12-04 (P0–P7; prices set). The branch stays
local until the whole build is tested.
Date: 2026-12-04
Branch rule: never push `main` or `V2`; `feat/strategy` is the local **testing
branch**; merge to `main` slowly, only after all cases and edge cases pass.
Branch: `feat/strategy` (local only, unrelated to any worktree)

## How this plan is used

- `STRATEGY.md` - the Vision section, approved 2026-12-04, is the acceptance
  policy for every change. This plan never overrides it; a change that fails the
  vision's accept/resist test is rejected here.
- `AGENTS.md` - product boundary, tenancy floor, hosting and branch rules.
- `docs/DECISIONS.md` - append-only ledger; every open decision below is
  recorded there as a question with a default before dependent code is written.
- One work package = one task prompt under `prompts/`, per governance section 5.

## Session protocol (one milestone per new session)

Every milestone runs in its **own new session**. Never start a second milestone
inside an existing session; the only state that crosses a session boundary is
what is written to disk (this plan, `docs/DECISIONS.md`, the prompt trail, the
code). This keeps each session small and avoids cluttering the one before it.

A milestone session starts by reading, in order: `docs/strategy/PLAN.md` (its own
milestone section), `STRATEGY.md`, `AGENTS.md`, `docs/DECISIONS.md`. It ends by
reporting its stopping point. **Do not merge to `main` while the strategy build
is in progress** (author, 2026-12-04): the whole P0–P7 build is tested first.

Entry conditions - do not start a milestone until these are met:

| Milestone | Entry condition |
| --- | --- |
| M0 | none |
| M1 | D1, D2, D3 answered in `docs/DECISIONS.md` (met 2026-12-04) |
| M2 | M1 complete and locally verified |
| M3 | D6 answered |
| M4 | D8 answered |
| M5 | D9 answered |
| M6 | D7 answered |
| M7 | D5 answered and the WHT question resolved |
| M8 | D4 answered |

## Baseline (what ships today)

- Identity Better Auth over Supabase Postgres, RLS plus application scoping.
- Invoicing (standard, pro-forma, credit, debit), discount modes, VAT and WHT,
  invoice numbering, clients, statement of account.
- Payments: Bachs collection (card or bank transfer), payment reference equals
  invoice number. No bank feed, no reconciliation import.
- Reminders (bounded sweep) and recurring drafts; exports as CSV/XLSX and the
  accountant packages already built.
- E-invoicing: a labelled mock sandbox only. No provider, no clearance.
- Entitlements: one paid plan (Pro), 14-day, 10-invoice trial, read-only on
  expiry. NGN only. Cloudflare Workers on the free plan, Hyperdrive for the
  database.

## What the vision changed

The approved vision widened the product on six fronts, in this order of care:
one authority for money, honesty and labels, corrections and a versioned trail,
tenant-safe roles, Nigerian-first e-invoicing, and cheap-by-default pricing and
delivery. Several of those confirm the baseline; the deltas to build are:
multi-tier pricing that gates delivery and team roles; versioned corrections;
per-invoice currency; AI drafting behind an opt-in; a customer pipeline into a
CRM; and a real NRS integration behind an experimental, everywhere-labelled flag.

## Priority map (vision principle → work → decision)

Priority is risk-adjusted: the vision's order of care, sequenced so the cheapest
reversible step lands first and the money path is never widened in the same
slice as a feature.

| Rank | Vision principle | Work package | Milestone | Decisions |
| --- | --- | --- | --- | --- |
| P0 | The acceptance policy itself | Record decisions, capture baseline, approve order | M0 | D1–D9 |
| P1 | Tenant-safe by construction + Cheap by default | Tier model and one capability gate; delivery surfaces gated | M1–M2 | D1–D3 |
| P2 | Corrections, history and never hostage | Versioned correction and grace delete | M3 | D6 |
| P3 | One authority for money | Per-invoice currency and live rate at issue | M4 | D8 |
| P4 | Honesty, evidence and a trail | Labelled AI drafting behind an owner opt-in | M5 | D9 |
| P5 | Scope: first contact to paid invoice | CRM pipeline, contacts/timeline, then sequences | M6 | D7 |
| P6 | Nigerian-first, accountant-ready | Real NRS provider behind an experimental flag | M7 | D5, Q-H |
| P7 | Cheap by default, and it says so | Paid-runtime trigger and hard automation ceiling | M8 | D4 |

Why money is P3 and not P0: the vision gives money the highest care, which is
exactly why it is not bundled. The existing single authority stays untouched
until the tier gate (P1) and the versioned trail (P2) are in place; then the
currency change lands alone, behind its own tests.

## Execution plan P0–P7

Every phase is one or two work packages, each with its own prompt. A phase
starts only when its decision gate is answered and ends when its exit test is
green. **No phase merges to `main`**: the branch stays local until P0–P7 are all
built and tested (author, 2026-12-04).

| Phase | Milestones | Deliverable | Decision gate | Exit test |
| --- | --- | --- | --- | --- |
| P0 | M0 | Decisions recorded, prices set, baseline captured, order approved | — | Ledger, plan and prices agree; baseline numbers written down. |
| P1 | M1, M2 | Free/Starter/Pro capability model; delivery and team-role gates | D1–D3 (done) | Capability matrix test; every delivery route denies Free/Starter and allows Pro; no bypass. |
| P2 | M3 | Versioned in-place correction; grace delete; superseded versions kept | D6 | Every version retrievable; the live link shows the current version and its marker; numbering unique; no silent loss. |
| P3 | M4 | Per-invoice currency; live rate at issue; NGN reporting only | D8 | One authority per invoice; no float; tax in the invoice's currency; NGN reports reconcile. |
| P4 | M5 | Labelled AI drafting; owner opt-in; reversible | D9 | Issued figures, numbering and compliance unreachable by AI; opt-in off by default; every change undoable. |
| P5 | M6 | Pipeline → contacts/timeline → sequences | D7 | The pipeline reaches an invoice without a duplicate customer; tenancy unchanged; send caps respected. |
| P6 | M7 | Real NRS provider behind a server-controlled experimental flag | D5 + Q-H | No surface can render experimental as clearance; an outage degrades to the labelled mock. |
| P7 | M8 | Measurable paid-runtime trigger; one hard automation ceiling | D4 | Trigger measurable; ceiling enforced in one place; decision recorded before any plan change. |

Cross-phase rules:

- One work package = one prompt. A phase may hold several prompts, but each
  prompt is a single slice with its own checks.
- Every phase re-runs the full suite at its end; the final P7 run is the merge
  gate.
- A phase that fails its exit test does not proceed; it is fixed or refuted in
  writing (vision, *Evidence*).

## Parallel execution (waves)

Two milestones may run in parallel only when neither consumes the other's new
code and both decision gates are answered. Each milestone runs in its **own
worktree and its own session**; one integrator (the main session) reviews and
merges the lanes in order. Nothing is pushed, and `feat/strategy` stays the
local integration branch.

| Wave | Lanes | Why this pairing |
| --- | --- | --- |
| W1 | M1 + M3 | M1 done 2026-12-04; M3 data layer done 2026-12-04 (M3b UI pending). |
| W2 | M2 (+ M3b) | M2 done 2026-12-04. Next: M3b (correction UI) + M4 (money). |
| W3 | M3b + M4 | Done 2026-12-04. M1–M4 all integrated on the testing branch. |
| W4 | M5 + M6a | Done 2026-12-05. M1–M6a all integrated on the testing branch. |
| V | H1 + P1 | Done 2026-12-05: audit holes closed (`5b93c4c`), Starter + annual on sale (`db5a40c`). Local migration verification passed (2026-12-06). |
| W6 | G1 + G2 | Done 2026-12-06: model gaps (`dc26cf8`) and the pipeline Pro gate (`af32a3e`). |
| W7 | F1 + F2 + F3 | Audit fixes from the 4-reviewer pass: db/security (F1), app correctness + rate limits (F2), accessibility/UI (F3). Then a re-audit. |
| W5 | M7 + M8 | Provider integration and the runtime trigger are independent; M7 needs D5 + Q-H, M8 needs D4. |

Lane rules:

- A lane edits only its own milestone's files. `docs/DECISIONS.md` and
  `docs/strategy/PLAN.md` are edited by the integrator, never by a lane.
- A lane commits code only on its own local branch, with no AI-local files and
  no `git add -f`. It never pushes and never merges.
- The integrator merges a lane only after its exit test is green, in wave
  order. A failed lane does not block the other lane from finishing, but
  neither merges until the wave is green.
- If a lane needs a decision that is not answered, it stops and reports; it
  does not invent the answer.

## Sequencing principles

1. Decision before code. A milestone starts only when its decisions are recorded.
2. Cheapest, highest-confidence, most reversible work first.
3. Money is the highest-risk surface; never weaken one authority for money to
   ship a feature.
4. Each milestone ends with a runnable check and a prompt trail.
5. Free tier first; a billed dependency or a paid runtime is a stop-and-ask step.
6. Work stays on `feat/strategy`; nothing merges to `main` until the whole
   P0–P7 build is tested (author, 2026-12-04). The `github` remote stays exactly
   `main` and `V2`, and `feat/strategy` is never pushed.

## Milestones

### M0 - Decisions and baseline (no product code)

- Record the open decisions below in `docs/DECISIONS.md` as questions with
  defaults; get author answers for D1, D2, D3 first. **Done 2026-12-04**, with
  prices: Starter ₦6,000/month, Pro ₦14,000/month.
- Order and merge rule agreed 2026-12-04: build P0–P7; **no merge to `main`**
  until every decision and milestone is built and tested.
- Acceptance: decisions recorded and plan approved (2026-12-04); baseline
  captured 2026-12-04 — 1650 tests passed / 97 skipped, typecheck clean,
  `pnpm check` 9 pre-existing errors / 359 warnings (see `docs/DECISIONS.md`),
  sweep budget 8 workspaces / 5000 ms, 65 migrations. Sign-in CPU is historical
  only (no production probe); `pnpm check` must be green before the final merge.
- Cost: none.

### M1 - Multi-tier entitlement and gated capability

- **Done 2026-12-04** (`828b8ea`), integrated on the testing branch. 1679 tests
  passed, 0 lint errors.
- Depends on D1 (tier boundaries) and D2 (pricing) — **answered 2026-12-04**:
  Starter ₦6,000/month, Pro ₦14,000/month (annual provisional, see below).
- Extend the existing `account_entitlements` model from one plan to tiers; keep
  the read-only expiry behaviour and the trial cap.
- Gate the two premium capabilities the vision names: delivery and wider team
  roles. Every tier must gate a real difference; no tier is a rename.
- Acceptance: entitlements, gating, and copy all agree; entitlement migration is
  reversible; tenant isolation intact; tests for each gate.
- Cost: none new; one extra RLS-checked read at most.

### M2 - Delivery gating

- **Done 2026-12-04** (`1f726b6`, integrated; `main` merged in at `d3ea1d3`).
  Every delivery surface is gated server-side; the member/owner entitlement read
  is solved; the `markInvoiceSent` token-less dead-end was found and fixed.
  1743 tests, 0 lint errors. Migrations not applied.
- Depends on M1.
- The free tier creates, previews and issues a document but cannot deliver: the
  public link, the emailed invoice and the hosted PDF belong to Starter
  (₦6,000) and Pro (₦14,000).
- Care: do not strand in-trial users mid-flow; define grandfathering, the
  trial's access to delivery and the upgrade path in the decision record.
- Acceptance: a Free account cannot reach a delivery surface; Starter and Pro
  can; no route bypasses the gate.
- Cost: neutral (delivery already exists; only the gate is added).

### M3 - Corrections, versions and grace delete

- **Done 2026-12-04**: data layer at `3bf67b4`, operator UI (M3b) at `04a2784`.
  Version table, `correct_invoice` RPC, public version marker, grace delete and
  the correction dialog/history. 1775 tests, 0 lint errors. No real-browser
  breakpoint run yet.
- Depends on D6 — **answered 2026-12-04**: the live link shows the latest
  version, superseded versions stay retrievable, buyer notification is not
  automatic, and the version marker ships with M3.
- Let a sent invoice be corrected in place with the superseded version kept; a
  saved buyer copy may differ from the live link, so the version trail must
  reconcile the two. Allow a grace-window delete of a never-delivered issued
  invoice; drafts and canceled invoices are removable outright.
- Touches the money path and the audit trail; write the data flow first.
- Acceptance: every version is retrievable; the public page shows the current
  version and its state; numbering stays unique; no silent history loss.
- Cost: one extra stored version per correction; R2/PDF storage watched.

### M4 - Multi-currency money authority

- **Done 2026-12-04** (`835beab`, integrated): per-invoice currency, a live
  rate captured at issue from `fawazahmed0/currency-api` (free, no key, CC0),
  NGN derived as a lens only, the static table removed. 1803 tests, 0 errors.
  Rate not applied to historical imports; the NGN report lens is a follow-up.
- Depends on D8 (currencies, rate source, rounding, tax).
- Per-invoice currency is the authority; pull a live rate at issue; derive the
  NGN equivalent for reporting and tax only; VAT and WHT computed in the
  invoice's currency. Highest-risk change on the money path.
- Acceptance: one authority per invoice; reports reconcile through NGN; rounding
  and tax tests; no float anywhere.
- Cost: one extra external call per foreign-currency issue (rate); within the
  subrequest budget.

### M5 - AI drafting and opt-in auto-apply

- **Done 2026-12-05** (`21b7175`, integrated): Workers AI
  (`@cf/meta/llama-3.2-1b-instruct`), owner opt-in **off by default**, drafts
  only, issued documents refused, strict parse so AI cannot set money/numbering/
  compliance, labelled and undoable. 1834 tests, 0 errors. No live AI call;
  migration not applied.
- Depends on D9 (provider, data handling).
- AI drafts line items and proposes prices and tax; auto-apply is a per-workspace
  owner opt-in, off by default, always labelled and reversible, and never runs on
  an issued document.
- Acceptance: disallowed changes (issued figures, numbering, compliance fields)
  are impossible by construction; the opt-in default is off; every AI change is
  visible and undoable.
- Cost: Workers AI or a provider, server-side only, rate-limited, with graceful
  degradation when the allowance runs out.

### M6 - CRM: pipeline to contacts to sequences

- **M6a done 2026-12-05** (`9a267bf`, integrated): pipeline stages +
  opportunities, member-select/owner-write RLS with cross-workspace guards, won
  → pro-forma via the existing quote path, audited. 1855 tests, 0 errors.
  Contacts/timeline/outbound sequences remain deferred.
- Depends on D7 (depth).
- Start from the quote-to-invoice path already present; add a lightweight
  pipeline, then contacts, then outbound sequences and an activity timeline.
  This is the largest scope expansion; keep the invoice and its trail at the
  centre.
- Acceptance: the pipeline leads to an invoice without duplicating customer
  records; consent and deliverability handled; tenancy unchanged.
- Cost: mostly storage and email sends; watch the Resend cap and subrequests.

### M7 - Real NRS integration

- **Sidelined 2026-12-06 (author).** No further NRS work for now; the enquiry to
  `support@mbs.gov.ng` stands and any reply can restart this later. Focus moves
  to a full test/audit of the app.
- **D5 answered 2026-12-05:** the real integration is the destination and a mock
  is no longer acceptable as a stand-in. Real path recorded in
  `docs/e-invoicing/NRS-INTEGRATION-PATH.md`; the route (SI + licensed APP
  partner, or SI accreditation via `mbs.gov.ng`) and credentials are the gate.
- Depends on D5 (provider and process) and resolving the open WHT question.
- Real submission is the destination; the experimental flag is allowed only
  while every result is labelled experimental on the app, the PDF and the email,
  and cannot render as cleared.
- Acceptance: no surface can show an experimental result as clearance; the flag
  is server-controlled; a provider outage degrades to the labelled mock.
- Cost: provider calls; keep them inside the free tier or record the decision.

### M8 - Paid runtime trigger and scale

- **D4 answered 2026-12-05:** stay on the free plan; no paid runtime. M8 is the
  hard, platform-derived automation ceiling and staying inside the free tier.
  The paid-runtime trigger is deferred; revisit only on a measured reliability
  breach. No upgrade, no billing.
- Depends on D4 (trigger).
- Keep the free tier as the home; adopt a paid runtime only when the recorded
  trigger is met. Automation keeps a hard, platform-derived ceiling so it can
  never exhaust a tick.
- Acceptance: the trigger is measurable; the ceiling is enforced in one place;
  the decision is recorded before any plan change.
- Cost: the one milestone that may add cost; stop-and-ask.

## Open decisions (recorded in docs/DECISIONS.md)

**Answered 2026-12-04, recorded in `docs/DECISIONS.md`:** D1 tier boundaries,
D2 pricing shape, D3 the second tier, the prices (second answer, same day), and
D6 corrections (latest version at the live link, no automatic buyer
notification, version marker in M3).

| Tier | Monthly | Annual |
| --- | --- | --- |
| Free | ₦0 (14-day / 10-invoice trial) | — |
| Starter | ₦6,000 | ₦57,600 (provisional) |
| Pro | ₦14,000 | ₦134,400 (provisional) |

Starter gates delivery only; Pro adds wider team roles and the capabilities D1
reserved. Pro's earlier ₦12,000/month and ₦115,200/year (2026-11-27) are
superseded. Annual figures apply the recorded 20% annual discount and stay
**provisional until confirmed**; only monthly is decided. Unbuilt Pro
capabilities are reserved, never advertised (vision honesty; 2026-10-29 T5
precedent).

Still open:

- D4 Paid-runtime trigger: returning paying customers versus a reliability floor.
  Default: a reliability breach in sign-in or the sweep, or N returning paying
  customers, whichever comes first. N is unset.
- D5 NRS provider and its production process, and the WHT mapping (Q-H).
- D7 CRM depth: pipeline only, or pipeline plus contacts plus sequences.
- D8 Currencies to support, the live-rate source, rounding, and tax treatment.
- D9 AI provider, data sent, retention, and the opt-in default.
- Annual prices for Starter and Pro (provisional figures above).

## Risks

- The money path is touched by M3 and M4; a mistake there is the costliest. Land
  them one at a time, behind tests, never in the same slice.
- Free-tier ceilings: sign-in already hit CPU limits once; new automation must
  keep the one-tick ceiling or it breaks everyone on that tick.
- Breadth without focus: M6 is a different product surface; if it starts pulling
  effort from the invoice trail, the vision's own resist test fires.
- Margins of compliance: M7 must never present an experimental result as clear.
- Shared checkout: other workstreams run in this repo; keep this work on
  `feat/strategy`. Every slice is verified locally, but nothing merges to
  `main` until P0–P7 pass (author, 2026-12-04).

## Execution protocol (per work package)

1. Write `prompts/<slug>.md` with status in-progress, per governance section 5.
2. Implement the smallest complete change; keep the vision's accept test in mind.
3. Verify: `pnpm typecheck`, `pnpm test` (focused then full), `biome check`,
   schema and RLS checks for Supabase work, and the Cloudflare acceptance
   checklist for hosting work.
4. Keep the slice on `feat/strategy`. Do not merge to `main` until P0–P7 are all
   built and tested; then merge once, verified. The remote stays `main` and
   `V2`, and `feat/strategy` is never pushed.
5. Docs-only commits use `--no-verify` (biome rejects `.md`; known hook defect).

## Definition of done

- The plan's milestones are approved and the open decisions are answered.
- Each milestone ships with its prompt trail, passing checks, and a recorded
  decision for anything the vision left to judgment.
- The full P0–P7 build passes its checks before the first merge to `main`, and
  `feat/strategy` was never pushed.
- The `github` remote still holds exactly `main` and `V2`.
