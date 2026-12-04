-- Invoicly M1: constrain `account_entitlements.plan` to the modelled tiers.
--
-- Tenancy family: **owner** (`owner_id`), unchanged. This file adds no table,
-- column, policy, grant, trigger or RPC: it only narrows the accepted text
-- values of the existing `plan` column so the capability model in
-- `src/lib/entitlement.ts` and the database agree.
--
-- Live values inspected on the linked project before writing this (2026-12-04,
-- read-only `group by plan, status`): `null` on trial/internal rows and `pro`
-- on the single active row. No other plan value exists.
--
-- Existing rows are preserved exactly: there is no UPDATE, no backfill and no
-- touched `paid_until`. `grant_plan_entitlement` keeps its monotonic behaviour;
-- a future grant with an unmodelled plan now fails loudly instead of writing a
-- value the application would silently treat as Free.
--
-- REVERSIBLE: the closing `down (reversible)` block is a comment-only
-- `drop constraint`; reversal never rewrites a row.
--
-- NOT APPLIED by this task. Applying it is an explicit operator step
-- (AGENTS.md §13.5).

-- Inspect-then-constrain: if an operator has written a plan value this model
-- does not know, stop with a readable error instead of letting the ALTER fail
-- with a generic constraint violation. The constraint would otherwise admit
-- the observed values plus the new tiers; any other value is unmodelled data
-- that must be inspected first.
do $$
declare
  v_unexpected text;
begin
  select string_agg(distinct plan, ', ' order by plan)
    into v_unexpected
    from public.account_entitlements
   where plan is not null
     and plan not in ('free', 'starter', 'pro');

  if v_unexpected is not null then
    raise exception
      'account_entitlements.plan contains unmodelled value(s): %. Inspect and migrate them before constraining the column.',
      v_unexpected
      using errcode = '23514';
  end if;
end;
$$;

alter table public.account_entitlements
  add constraint account_entitlements_plan_known
  check (plan is null or plan in ('free', 'starter', 'pro'));

-- down (reversible)
--
-- alter table public.account_entitlements
--   drop constraint if exists account_entitlements_plan_known;