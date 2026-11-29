-- Invoicly WP-1: account trial + entitlement state and the tenant write guard.
--
-- Tenancy family: **owner** (`owner_id`), the same plain-text Better Auth user
-- id used by every other `owner_id` column in the schema. There is deliberately
-- no foreign key into `better_auth` (the identity tables live in a separate
-- issuer schema and are never a public-SQL dependency). One row per owner
-- account, not per workspace: every workspace an owner creates shares one
-- trial clock.
--
-- This migration is enforcement, not UI. Writes go from the browser straight
-- through Supabase PostgREST + RLS, so the only boundary that actually holds is
-- a trigger that runs *before* every tenant write and raises when the owner's
-- entitlement has lapsed. The existing A9 RLS policies are unchanged; the
-- guard sits in front of them and never replaces them.
--
-- What stays live at expiry: public invoice pages (`anon`), inbound payment
-- collection (`service_role` webhooks), cron/mailers (`service_role`), account
-- deletion (project-owner connection), and workspace switching
-- (`active_workspaces`). The guard keys off the JWT role, so all of those pass
-- untouched. See the exemption block above the trigger list for the full
-- reasoning.
--
-- REVERSIBLE: the closing `down (reversible)` block drops every trigger,
-- function, table, and enum this file creates, in dependency order.
--
-- NOT APPLIED YET. Applying this to the linked project adds an entitlement row
-- for every production owner and flips expired accounts to read-only, so it is
-- an explicit operator step (AGENTS.md §13.5). Do not push it as a side effect
-- of a code change.
--
-- VERIFIED LOCALLY (2026-11-27): `supabase db reset` applies the full 63-file
-- chain with no error on this file, and the write guard was exercised with
-- `SET LOCAL ROLE authenticated` + synthetic `request.jwt.claims` (expired
-- insert/update/delete refused with PT403/ACCOUNT_READ_ONLY, a foreign
-- `owner_id` ignored, a member in an expired workspace refused, owner transfer
-- forbidden, live trial and `internal` allowed, service_role unaffected).
-- Run the same reset before applying here: a regex test cannot prove SQL
-- parses. Note the explicit `::public.entitlement_status` casts below — on an
-- `INSERT ... SELECT`/`CASE` a bare literal infers as `text` and Postgres
-- rejects it.

create type public.entitlement_status as enum (
  'trial',
  'active',
  'expired',
  'internal'
);

create table public.account_entitlements (
  owner_id text primary key,
  status public.entitlement_status not null default 'trial',
  trial_started_at timestamptz not null default now(),
  trial_ends_at timestamptz not null,
  plan text,
  paid_until timestamptz,
  -- The `paid_until` value a renewal reminder was already sent for. One
  -- reminder per purchased period. Store the `paid_until` VALUE (never the
  -- send time): the sweep already sent it when this is >= `paid_until`.
  renewal_reminder_sent_for timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- An `active` row with no end instant would be ambiguous: the guard fails
  -- closed on it and the UI hides Pro, so no such row is meaningful. Enforce
  -- it at the table so a manual operator edit cannot create one.
  constraint account_entitlements_active_has_period
    check (status <> 'active' or paid_until is not null)
);

-- The renewal sweep looks for a narrow slice: active rows whose paid period
-- ends within the reminder window. The primary key lookup (write guard) is
-- unaffected; this index only serves the once-a-day sweep.
create index account_entitlements_renewal_sweep_idx
  on public.account_entitlements (status, paid_until)
  where status = 'active';

alter table public.account_entitlements enable row level security;

revoke all on table public.account_entitlements from public, anon, authenticated;
grant select on table public.account_entitlements to authenticated;
grant select, insert, update, delete on table public.account_entitlements to service_role;

-- A signed-in user may read only their own entitlement. There is deliberately
-- no authenticated INSERT/UPDATE/DELETE policy: fulfilment and operator grants
-- go through `service_role` (the RPC below).
create policy account_entitlements_select
  on public.account_entitlements
  for select
  to authenticated
  using (owner_id = app.current_user_id());

-- ---------------------------------------------------------------------------
-- Single source of truth for never-expiring accounts: CI / live-test fixture
-- ids (the live tenancy suite mints `a10-rls-a-<timestamp>` /
-- `a10-rls-b-<timestamp>`; the other prefixes cover the e2e and fixture
-- namespaces) plus the operator allowlist of verified Better Auth emails.
-- Both the seed trigger and the backfill call this, so a future signup cannot
-- miss the allowlist just because it happened after the migration ran.
create or replace function app.is_internal_owner(p_owner_id text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    p_owner_id like 'a10-rls-%'
    or p_owner_id like 'a10-%'
    or p_owner_id like 'e2e-%'
    or p_owner_id like 'test-%'
    or p_owner_id like 'ci-%'
    or exists (
      select 1
      from better_auth."user" u
      where u.id = p_owner_id
        and lower(u.email) = any (
          -- ALLOWLIST: operator account emails (lowercased)
          array['roxxam01@gmail.com']::text[]
        )
    );
$$;

revoke all on function app.is_internal_owner(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Seed one trial clock per owner when the first workspace is created.
-- ON CONFLICT DO NOTHING means a re-created workspace never resets the clock.
-- SECURITY DEFINER so RLS on `account_entitlements` does not hide the insert
-- from the acting user; `search_path` is pinned against hijacking.
create or replace function app.seed_account_entitlement()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_internal boolean := app.is_internal_owner(new.owner_id);
begin
  insert into public.account_entitlements (
    owner_id, status, trial_started_at, trial_ends_at
  )
  values (
    new.owner_id,
    case
      when v_internal then 'internal'::public.entitlement_status
      else 'trial'::public.entitlement_status
    end,
    now(),
    case when v_internal then now() else now() + interval '14 days' end
  )
  on conflict (owner_id) do nothing;
  return new;
end;
$$;

revoke all on function app.seed_account_entitlement() from public, anon, authenticated;

drop trigger if exists workspaces_seed_account_entitlement on public.workspaces;
create trigger workspaces_seed_account_entitlement
  after insert on public.workspaces
  for each row
  execute function app.seed_account_entitlement();

-- ---------------------------------------------------------------------------
-- Backfill existing owners. Every distinct workspace owner gets a 14-day trial
-- row unless one already exists; `DO NOTHING` keeps this idempotent and never
-- resets a clock that the seed trigger already started.
insert into public.account_entitlements (
  owner_id, status, trial_started_at, trial_ends_at
)
select distinct
  w.owner_id,
  'trial'::public.entitlement_status,
  now(),
  now() + interval '14 days'
from public.workspaces w
where w.owner_id is not null
on conflict (owner_id) do nothing;

-- CI / live-test fixture accounts and the operator allowlist never expire.
-- `app.is_internal_owner` owns the list; this backfill applies it to rows the
-- seed trigger did not create (owners whose workspaces predate this migration).
update public.account_entitlements e
set status = 'internal',
    updated_at = now()
where app.is_internal_owner(e.owner_id);

-- ---------------------------------------------------------------------------
-- The write guard. Attached BEFORE INSERT/UPDATE/DELETE to every user-writable
-- tenant table. Only the `authenticated` JWT role is gated; `service_role`,
-- `anon`, and direct project-owner connections pass untouched.
create or replace function app.assert_account_can_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row jsonb;
  v_owner text;
  v_entitlement public.account_entitlements%rowtype;
begin
  -- No end-user JWT: service_role webhooks/cron/mailers, anon public invoice
  -- pages, and the project-owner connection used by account deletion.
  if coalesce(auth.role(), '') <> 'authenticated' then
    return coalesce(new, old);
  end if;

  -- The tenant anchor is the row that ALREADY EXISTS for UPDATE/DELETE. NEW
  -- is only trusted on INSERT: otherwise an expired owner could put an
  -- active/internal `owner_id` or a different `workspace_id` in the UPDATE
  -- payload and be judged by the account they claimed to be.
  v_row := case
    when tg_op = 'INSERT' then to_jsonb(new)
    else to_jsonb(old)
  end;

  -- Only the current owner may transfer workspace ownership. `workspaces_update`
  -- RLS only requires membership, so without this a member could rewrite
  -- `owner_id` and point the workspace at an internal or paying account.
  if tg_op = 'UPDATE'
     and tg_table_name = 'workspaces'
     and (to_jsonb(new) ->> 'owner_id') is distinct from (to_jsonb(old) ->> 'owner_id')
     and (to_jsonb(old) ->> 'owner_id') is distinct from app.current_user_id()
  then
    raise exception 'WORKSPACE_OWNER_CHANGE_FORBIDDEN'
      using errcode = 'PT403',
            hint = 'Only the workspace owner can transfer ownership.';
  end if;

  -- Workspace first: it is the anchor RLS actually enforces. A row `owner_id`
  -- is not pinned by RLS on workspace-scoped tables (`clients_insert` only
  -- requires membership), so trusting it first let an expired owner send a
  -- made-up owner_id, miss the entitlement row, and hit the fail-open branch.
  -- Owner-scoped tables have no workspace anchor and their RLS pins
  -- `owner_id = current_user_id()`, so the fallback is safe.
  if v_row ->> 'workspace_id' is not null then
    select w.owner_id
      into v_owner
      from public.workspaces w
     where w.id = (v_row ->> 'workspace_id')::uuid;
  end if;
  if v_owner is null then
    v_owner := v_row ->> 'owner_id';
  end if;

  -- Rows with no tenant anchor (for example a null-owner legacy client) are
  -- not gated; there is no account clock to expire.
  if v_owner is null then
    return coalesce(new, old);
  end if;

  select *
    into v_entitlement
    from public.account_entitlements e
   where e.owner_id = v_owner;

  -- Fail open only when there is genuinely no account clock to consult. With
  -- the workspace anchor above, a real workspace always resolves to its owner,
  -- who always has a row (seed trigger + backfill). The remaining reachable
  -- cases are a null-owner legacy row or a transient pre-backfill row.
  --
  -- Known limit: on the owner-scoped tables (reminder_*, tax_profiles,
  -- collections_cases, integration_*) there is no `workspace_id`, so the
  -- anchor is the row's own `owner_id`. A member of an expired-owner workspace
  -- who owns no workspace of their own therefore has no row and fails open
  -- here. These are per-account rows the member owns outright, are not the
  -- workspace's invoices/clients, and the UI gate plus workspace-scoped
  -- tables still block the lapsed owner. A workspace-scoped owner is always
  -- gated through `workspaces.owner_id` above.
  if not found then
    return coalesce(new, old);
  end if;

  if v_entitlement.status = 'internal' then
    return coalesce(new, old);
  end if;

  if v_entitlement.status = 'active'
     and v_entitlement.paid_until is not null
     and v_entitlement.paid_until > now()
  then
    return coalesce(new, old);
  end if;

  if v_entitlement.status = 'trial'
     and v_entitlement.trial_ends_at > now()
  then
    return coalesce(new, old);
  end if;

  -- The positional string is the error message; do not also pass
  -- USING message = ... (Postgres rejects the duplicate option).
  raise exception 'ACCOUNT_READ_ONLY'
    using errcode = 'PT403',
          hint = 'Your free trial has ended. Upgrade to keep editing.';
end;
$$;

revoke all on function app.assert_account_can_write() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Attach the guard to exactly the user-writable tenant tables, split by
-- operation so exemptions hold. The list is explicit; no table is skipped
-- silently.
--
-- Exemptions (deliberately NOT in the list):
--   * workspaces INSERT — a new owner must be able to create the workspace
--     that starts the trial clock. UPDATE/DELETE are gated; account deletion
--     runs on the project-owner connection and bypasses the guard entirely.
--   * active_workspaces — switching the active workspace must keep working
--     when the account is read-only, and it is a per-user pointer rather than
--     tenant content.
--   * invoice_exports — the audit/export path must remain usable read-only so
--     an expired owner can still download their data.
--   * audit_logs, job_runs — server-only instrumentation. Members have SELECT
--     only on audit_logs, and job_runs is `using(false)` / `with check(false)`,
--     so there is no authenticated write to gate.
--   * account_entitlements — written only by service_role and the RPC below;
--     the guard reads this table, so guarding it would recurse.
--   * public_rate_limit_windows — RPC/service_role bookkeeping with no tenant
--     anchor and no authenticated write grant.
--   * integration_connections, integration_webhooks, better_auth.*,
--     invoice_audit_log, invoice_submission_attempts — service_role/RPC or
--     trigger-owned; there is no authenticated write policy.
--
-- `expenses` and `payment_claims` have no DELETE policy (a row is voided or
-- resolved instead), so they get INSERT/UPDATE only.
do $$
declare
  v_table text;
  v_op text;
begin
  for v_table, v_op in
    select t.table_name, t.op
    from (values
      ('workspaces', 'update'),
      ('workspaces', 'delete'),
      ('workspace_members', 'insert'),
      ('tax_profiles', 'insert'),
      ('tax_profiles', 'update'),
      ('tax_profiles', 'delete'),
      ('clients', 'insert'),
      ('clients', 'update'),
      ('clients', 'delete'),
      ('products', 'insert'),
      ('products', 'update'),
      ('products', 'delete'),
      ('invoices', 'insert'),
      ('invoices', 'update'),
      ('invoices', 'delete'),
      ('payment_transactions', 'insert'),
      ('payment_transactions', 'update'),
      ('payment_transactions', 'delete'),
      ('payment_charges', 'insert'),
      ('payment_charges', 'update'),
      ('payment_charges', 'delete'),
      ('recurring_invoice_schedules', 'insert'),
      ('recurring_invoice_schedules', 'update'),
      ('recurring_invoice_schedules', 'delete'),
      ('recurring_invoice_runs', 'insert'),
      ('recurring_invoice_runs', 'update'),
      ('recurring_invoice_runs', 'delete'),
      ('invoice_delivery_events', 'insert'),
      ('invoice_delivery_events', 'update'),
      ('invoice_delivery_events', 'delete'),
      ('email_events', 'insert'),
      ('email_events', 'update'),
      ('email_events', 'delete'),
      ('reminder_rules', 'insert'),
      ('reminder_rules', 'update'),
      ('reminder_rules', 'delete'),
      ('reminder_runs', 'insert'),
      ('reminder_runs', 'update'),
      ('reminder_runs', 'delete'),
      ('reminder_events', 'insert'),
      ('reminder_events', 'update'),
      ('reminder_events', 'delete'),
      ('collections_cases', 'insert'),
      ('collections_cases', 'update'),
      ('collections_cases', 'delete'),
      ('integration_sync_jobs', 'insert'),
      ('integration_sync_jobs', 'update'),
      ('integration_sync_jobs', 'delete'),
      ('integration_logs', 'insert'),
      ('integration_logs', 'update'),
      ('integration_logs', 'delete'),
      ('expenses', 'insert'),
      ('expenses', 'update'),
      ('payment_claims', 'insert'),
      ('payment_claims', 'update')
    ) as t(table_name, op)
  loop
    if v_op not in ('insert', 'update', 'delete') then
      raise exception 'unsupported account guard operation: %', v_op;
    end if;

    execute format(
      'drop trigger if exists %I on public.%I',
      'account_write_guard_' || v_table || '_' || v_op,
      v_table
    );
    execute format(
      'create trigger %I before %s on public.%I for each row execute function app.assert_account_can_write()',
      'account_write_guard_' || v_table || '_' || v_op,
      v_op,
      v_table
    );
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Fulfilment RPC. Called only by the service-role client from the Bachs
-- webhook (src/server/data/entitlements.ts). Monotonic and idempotent:
--   * an `internal` row is never downgraded and keeps its plan;
--   * `paid_until` only moves forward, so replaying the same period is a no-op
--     and a later purchase extends it.
create or replace function public.grant_plan_entitlement(
  p_owner_id text,
  p_plan text,
  p_paid_until timestamptz
)
returns public.account_entitlements
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.account_entitlements;
begin
  -- Defense in depth: the table CHECK also forbids an `active` row with no
  -- period, and the guard fails closed on one. Reject it here with a clear
  -- error instead of surfacing a constraint violation.
  if p_paid_until is null then
    raise exception 'paid_until is required for a plan grant'
      using errcode = '22004';
  end if;
  if p_owner_id is null or btrim(p_owner_id) = '' then
    raise exception 'owner_id is required for a plan grant'
      using errcode = '22004';
  end if;

  insert into public.account_entitlements as e (
    owner_id, status, trial_started_at, trial_ends_at, plan, paid_until
  )
  values (
    p_owner_id, 'active'::public.entitlement_status, now(), now(), p_plan, p_paid_until
  )
  on conflict (owner_id) do update
    set status = case
          when e.status = 'internal' then e.status
          else 'active'::public.entitlement_status
        end,
        plan = case
          when e.status = 'internal' then e.plan
          else excluded.plan
        end,
        paid_until = greatest(
          coalesce(e.paid_until, excluded.paid_until),
          excluded.paid_until
        ),
        updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.grant_plan_entitlement(text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.grant_plan_entitlement(text, text, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- Renewal reminders. There is no auto-renew, so the scheduler emails the owner
-- before `paid_until`. This RPC is the only way to join the entitlement row to
-- the Better Auth email (PostgREST cannot reach `better_auth`), and it returns
-- only rows that have not already been reminded for the current period.
-- Bounded so one tick cannot exceed the Workers subrequest budget.
create or replace function public.list_due_renewals(
  p_days integer default 7,
  p_limit integer default 10
)
returns table (
  owner_id text,
  email text,
  plan text,
  paid_until timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select e.owner_id, u.email, e.plan, e.paid_until
  from public.account_entitlements e
  join better_auth."user" u on u.id = e.owner_id
  where e.status = 'active'
    and e.paid_until is not null
    and e.paid_until > now()
    and e.paid_until <= now() + make_interval(
      days => least(greatest(coalesce(p_days, 7), 1), 30)
    )
    and (
      e.renewal_reminder_sent_for is null
      or e.renewal_reminder_sent_for < e.paid_until
    )
  order by e.paid_until
  limit least(greatest(coalesce(p_limit, 10), 1), 50);
$$;

revoke all on function public.list_due_renewals(integer, integer) from public, anon, authenticated;
grant execute on function public.list_due_renewals(integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- down (reversible) — run to remove every object this migration adds.
-- The blocks below are comments, not an executable migration: apply them by
-- hand on a scratch database when you need to roll back.
--
--   drop trigger if exists workspaces_seed_account_entitlement on public.workspaces;
--   drop trigger if exists account_write_guard_workspaces_update on public.workspaces;
--   drop trigger if exists account_write_guard_workspaces_delete on public.workspaces;
--   drop trigger if exists account_write_guard_workspace_members_insert on public.workspace_members;
--   drop trigger if exists account_write_guard_tax_profiles_insert on public.tax_profiles;
--   drop trigger if exists account_write_guard_tax_profiles_update on public.tax_profiles;
--   drop trigger if exists account_write_guard_tax_profiles_delete on public.tax_profiles;
--   drop trigger if exists account_write_guard_clients_insert on public.clients;
--   drop trigger if exists account_write_guard_clients_update on public.clients;
--   drop trigger if exists account_write_guard_clients_delete on public.clients;
--   drop trigger if exists account_write_guard_products_insert on public.products;
--   drop trigger if exists account_write_guard_products_update on public.products;
--   drop trigger if exists account_write_guard_products_delete on public.products;
--   drop trigger if exists account_write_guard_invoices_insert on public.invoices;
--   drop trigger if exists account_write_guard_invoices_update on public.invoices;
--   drop trigger if exists account_write_guard_invoices_delete on public.invoices;
--   drop trigger if exists account_write_guard_payment_transactions_insert on public.payment_transactions;
--   drop trigger if exists account_write_guard_payment_transactions_update on public.payment_transactions;
--   drop trigger if exists account_write_guard_payment_transactions_delete on public.payment_transactions;
--   drop trigger if exists account_write_guard_payment_charges_insert on public.payment_charges;
--   drop trigger if exists account_write_guard_payment_charges_update on public.payment_charges;
--   drop trigger if exists account_write_guard_payment_charges_delete on public.payment_charges;
--   drop trigger if exists account_write_guard_recurring_invoice_schedules_insert on public.recurring_invoice_schedules;
--   drop trigger if exists account_write_guard_recurring_invoice_schedules_update on public.recurring_invoice_schedules;
--   drop trigger if exists account_write_guard_recurring_invoice_schedules_delete on public.recurring_invoice_schedules;
--   drop trigger if exists account_write_guard_recurring_invoice_runs_insert on public.recurring_invoice_runs;
--   drop trigger if exists account_write_guard_recurring_invoice_runs_update on public.recurring_invoice_runs;
--   drop trigger if exists account_write_guard_recurring_invoice_runs_delete on public.recurring_invoice_runs;
--   drop trigger if exists account_write_guard_invoice_delivery_events_insert on public.invoice_delivery_events;
--   drop trigger if exists account_write_guard_invoice_delivery_events_update on public.invoice_delivery_events;
--   drop trigger if exists account_write_guard_invoice_delivery_events_delete on public.invoice_delivery_events;
--   drop trigger if exists account_write_guard_email_events_insert on public.email_events;
--   drop trigger if exists account_write_guard_email_events_update on public.email_events;
--   drop trigger if exists account_write_guard_email_events_delete on public.email_events;
--   drop trigger if exists account_write_guard_reminder_rules_insert on public.reminder_rules;
--   drop trigger if exists account_write_guard_reminder_rules_update on public.reminder_rules;
--   drop trigger if exists account_write_guard_reminder_rules_delete on public.reminder_rules;
--   drop trigger if exists account_write_guard_reminder_runs_insert on public.reminder_runs;
--   drop trigger if exists account_write_guard_reminder_runs_update on public.reminder_runs;
--   drop trigger if exists account_write_guard_reminder_runs_delete on public.reminder_runs;
--   drop trigger if exists account_write_guard_reminder_events_insert on public.reminder_events;
--   drop trigger if exists account_write_guard_reminder_events_update on public.reminder_events;
--   drop trigger if exists account_write_guard_reminder_events_delete on public.reminder_events;
--   drop trigger if exists account_write_guard_collections_cases_insert on public.collections_cases;
--   drop trigger if exists account_write_guard_collections_cases_update on public.collections_cases;
--   drop trigger if exists account_write_guard_collections_cases_delete on public.collections_cases;
--   drop trigger if exists account_write_guard_integration_sync_jobs_insert on public.integration_sync_jobs;
--   drop trigger if exists account_write_guard_integration_sync_jobs_update on public.integration_sync_jobs;
--   drop trigger if exists account_write_guard_integration_sync_jobs_delete on public.integration_sync_jobs;
--   drop trigger if exists account_write_guard_integration_logs_insert on public.integration_logs;
--   drop trigger if exists account_write_guard_integration_logs_update on public.integration_logs;
--   drop trigger if exists account_write_guard_integration_logs_delete on public.integration_logs;
--   drop trigger if exists account_write_guard_expenses_insert on public.expenses;
--   drop trigger if exists account_write_guard_expenses_update on public.expenses;
--   drop trigger if exists account_write_guard_payment_claims_insert on public.payment_claims;
--   drop trigger if exists account_write_guard_payment_claims_update on public.payment_claims;
--   drop function if exists app.assert_account_can_write();
--   drop function if exists app.seed_account_entitlement();
--   drop function if exists app.is_internal_owner(text);
--   drop function if exists public.grant_plan_entitlement(text, text, timestamptz);
--   drop function if exists public.list_due_renewals(integer, integer);
--   drop table if exists public.account_entitlements;
--   drop type if exists public.entitlement_status;