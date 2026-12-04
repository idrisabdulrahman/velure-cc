-- Invoicly M5 — per-workspace AI drafting opt-in (default off).
--
-- Tenancy family: **workspace** (`workspaces.id`), unchanged. This file adds
-- one column and nothing else — no table, policy, trigger, RPC or grant. The
-- workspace RLS update policy (`workspaces_update`,
-- 20260815190830_phase_a9_activate_rls_policies.sql) already restricts the
-- write to a workspace owner/member; the M5 opt-in route additionally requires
-- the workspace OWNER (resolved server-side from the verified session), so a
-- plain member cannot turn the feature on or off.
--
-- The opt-in is OFF for every existing workspace and every new one: `not null
-- default false`, so no row is rewritten and no backfill is needed. AI never
-- writes money, numbering or compliance fields, and the M5 endpoint refuses any
-- document that is not a draft server-side; this column only records whether
-- the workspace owner has enabled the *drafting* affordance at all.
--
-- REVERSIBLE: the closing `down` comment drops the column. Nothing else reads
-- it, so reversal restores the exact pre-M5 schema and loses only the recorded
-- opt-in value.
--
-- NOT APPLIED by this task. Applying it to the linked project is an explicit
-- operator step (AGENTS.md §13.5); this migration only adds schema.

alter table public.workspaces
  add column if not exists ai_drafting_opt_in boolean not null default false;

comment on column public.workspaces.ai_drafting_opt_in is
  'M5: workspace owner opt-in for AI drafting. Off by default; drafts only; never an issued document.';

-- down (reversible)
--
-- alter table public.workspaces drop column if exists ai_drafting_opt_in;
