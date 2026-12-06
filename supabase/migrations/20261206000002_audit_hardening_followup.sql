-- Invoicly F4a — audit-hardening follow-ups (database + security).
--
-- The 2026-12-06 re-audit confirmed the W7 fixes and named these follow-ups
-- (docs/DECISIONS.md, "Re-audit: W7 fixes hold; follow-ups opened as F4").
-- Each section below names the finding it fixes.
--
--   DB H-1 / Security M-2  the `opportunities` RLS `WITH CHECK` pins are inert
--         for `service_role` (BYPASSRLS), so a bypassing writer could still
--         cross-link tenants. A BEFORE INSERT OR UPDATE trigger now enforces
--         the same-workspace pins for EVERY role (service_role included).
--   DB M-1  workspace creation aborted for an owner whose entitlement row had
--         already lapsed: the M6a pipeline seed trigger inserts into
--         `pipeline_stages`, which the W7 migration attached the account write
--         guard to, so the guard fired the account clock against the very
--         workspace being created. The seed function now sets the
--         transaction-local `invoicly.workspace_seed` flag and
--         `app.assert_account_can_write()` steps aside when it is `'1'`.
--   DB M-2  the missing FK indexes `opportunities(client_id)` and
--         `opportunities(stage_id)` (the composite `(workspace_id, …)` indexes
--         do not serve an FK lookup by the FK column alone).
--   Security L1  `public.invoice_versions_block_truncate()` was left executable
--         by PUBLIC (Postgres grants EXECUTE to PUBLIC by default). Revoked.
--
-- REVERSIBLE: the `down (reversible)` block at the bottom is commented,
-- hand-run SQL that restores the pre-F4a state. The up migration rewrites no
-- row; it adds one trigger + function + two indexes, a revoke, and replaces
-- two function bodies.
--
-- NOT APPLIED YET: applying this to the linked project is an explicit operator
-- step (AGENTS.md §13.5).
--
-- VERIFIED LOCALLY: `pnpm typecheck` and the focused migration-contract suite
-- (`src/server/data/audit-hardening-followup-migration.test.ts`) parse this
-- file as text. Running the real DDL requires `supabase db reset` on a scratch
-- database, which is deliberately out of scope for this lane (no live DB).

-- ---------------------------------------------------------------------------
-- DB H-1 / Security M-2 — same-workspace tenancy pins for every role.
--
-- The W7 policies (`opportunities_insert` / `opportunities_update`) pin
-- `client_id`, `stage_id`, `owner_id` and `converted_invoice_id` to the
-- opportunity's workspace, but a policy only ever runs for the roles it is
-- granted to (`authenticated`); `service_role` bypasses RLS entirely, so those
-- WITH CHECK sub-selects never execute for a service-role writer. A trigger is
-- the only place the pin holds for service_role too.
--
-- SECURITY DEFINER is required and justified: the function reads
-- `public.clients`, `public.pipeline_stages`, `public.workspace_members` and
-- `public.invoices` (all RLS-protected) to compare them against the NEW row's
-- workspace, and a direct `service_role` write would otherwise see only the
-- rows its own bypass admits. The function is server-owned, has a pinned
-- search_path, and only ever reads the row being written.
create or replace function public.opportunities_tenancy_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- client_id must belong to the opportunity's workspace.
  if not exists (
    select 1 from public.clients c
    where c.id = new.client_id
      and c.workspace_id = new.workspace_id
  ) then
    raise exception 'OPPORTUNITY_CLIENT_WORKSPACE_MISMATCH'
      using errcode = 'PT403',
            hint = 'The opportunity client must belong to the same workspace.';
  end if;

  -- stage_id must belong to the opportunity's workspace.
  if not exists (
    select 1 from public.pipeline_stages s
    where s.id = new.stage_id
      and s.workspace_id = new.workspace_id
  ) then
    raise exception 'OPPORTUNITY_STAGE_WORKSPACE_MISMATCH'
      using errcode = 'PT403',
            hint = 'The opportunity stage must belong to the same workspace.';
  end if;

  -- owner_id is null or a member of the opportunity's workspace.
  if new.owner_id is not null
     and not exists (
       select 1 from public.workspace_members o
       where o.workspace_id = new.workspace_id
         and o.user_id = new.owner_id
     )
  then
    raise exception 'OPPORTUNITY_OWNER_WORKSPACE_MISMATCH'
      using errcode = 'PT403',
            hint = 'The opportunity owner must be a member of the same workspace.';
  end if;

  -- converted_invoice_id is null or an invoice in the same workspace.
  if new.converted_invoice_id is not null
     and not exists (
       select 1 from public.invoices i
       where i.id = new.converted_invoice_id
         and i.workspace_id = new.workspace_id
     )
  then
    raise exception 'OPPORTUNITY_INVOICE_WORKSPACE_MISMATCH'
      using errcode = 'PT403',
            hint = 'The converted invoice must belong to the same workspace.';
  end if;

  return new;
end;
$$;

revoke all on function public.opportunities_tenancy_guard()
  from public, anon, authenticated;

-- BEFORE INSERT OR UPDATE, not two triggers: the same four pins apply to both
-- writes. There is no DELETE path for opportunities (no DELETE grant, no
-- DELETE policy), so no DELETE arm is needed.
drop trigger if exists opportunities_tenancy_guard on public.opportunities;
create trigger opportunities_tenancy_guard
  before insert or update on public.opportunities
  for each row execute function public.opportunities_tenancy_guard();

-- ---------------------------------------------------------------------------
-- DB M-1 — let workspace creation seed the board without the account guard.
--
-- The W7 migration attached `app.assert_account_can_write()` BEFORE
-- INSERT/UPDATE to `public.pipeline_stages` (H-2). A new workspace seeds its
-- default stages through `seed_workspace_pipeline_stages`, which fires inside
-- the `insert into public.workspaces` transaction as the creating
-- `authenticated` user — so the guard resolved the just-created workspace's
-- owner, read an entitlement row that had already lapsed, and raised
-- ACCOUNT_READ_ONLY, aborting the workspace insert itself.
--
-- Creating the workspace must not be gated by the account clock the workspace
-- is creating, so the seed sets `invoicly.workspace_seed` transaction-locally
-- and the guard returns early on it. `set_config(..., true)` is
-- transaction-scoped and can only be set by this SECURITY DEFINER seed
-- function; every other guard behaviour is unchanged.
create or replace function public.seed_workspace_pipeline_stages()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  -- Mark this transaction as the workspace-creation seed so the account write
  -- guard on pipeline_stages steps aside for it (see app.assert_account_can_write).
  perform set_config('invoicly.workspace_seed', '1', true);

  insert into public.pipeline_stages (workspace_id, name, sort_order, kind) values
    (new.id, 'Lead', 10, 'open'),
    (new.id, 'Contacted', 20, 'open'),
    (new.id, 'Quoted', 30, 'open'),
    (new.id, 'Won', 40, 'won'),
    (new.id, 'Lost', 50, 'lost')
  on conflict (workspace_id, name) do nothing;
  return new;
end;
$$;

revoke all on function public.seed_workspace_pipeline_stages()
  from public, anon, authenticated;

-- The guard body is the 20261201000000_trial_invoice_cap.sql body verbatim,
-- plus the transaction-local workspace-seed exemption below; every other line
-- is byte-identical. The exemption is checked before the JWT-role gate so the
-- seed passes regardless of who triggered the workspace insert.
create or replace function app.assert_account_can_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row jsonb;
  v_owner text;
begin
  -- F4a DB M-1: the workspace-creation pipeline seed runs in the same
  -- transaction as the workspace insert. It is not user data entry and must
  -- not be judged by the account clock the workspace is creating. Only the
  -- SECURITY DEFINER seed function sets this flag, transaction-locally.
  if current_setting('invoicly.workspace_seed', true) = '1' then
    return coalesce(new, old);
  end if;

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

  -- `owner_is_writable` also returns true when no entitlement row exists, which
  -- preserves the WP-1 fail-open branch for a null-owner legacy / pre-backfill
  -- row. It adds the invoice ceiling to the trial allowance.
  if app.owner_is_writable(v_owner) then
    return coalesce(new, old);
  end if;

  -- Distinguish the invoice ceiling (a trial that is still inside its clock)
  -- from a lapsed clock so the client can show an accurate message.
  if exists (
    select 1
      from public.account_entitlements e
     where e.owner_id = v_owner
       and e.status = 'trial'
       and e.trial_ends_at > now()
  ) then
    raise exception 'TRIAL_INVOICE_LIMIT_REACHED'
      using errcode = 'PT403',
            hint = 'Your free trial covers 10 invoices. Upgrade to keep editing.';
  end if;

  -- The positional string is the error message; do not also pass
  -- USING message = ... (Postgres rejects the duplicate option).
  raise exception 'ACCOUNT_READ_ONLY'
    using errcode = 'PT403',
          hint = 'Your free trial has ended. Upgrade to keep editing.';
end;
$$;

revoke all on function app.assert_account_can_write()
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- DB M-2 — the missing FK indexes.
--
-- The M6a composite indexes lead with `workspace_id`
-- (`opportunities_workspace_client_idx`, `opportunities_workspace_stage_idx`),
-- so an FK reverse lookup by `client_id`/`stage_id` alone cannot use them. Both
-- FK columns get their own index, matching the W7
-- `opportunities_converted_invoice_idx`.
create index if not exists opportunities_client_id_idx
  on public.opportunities (client_id);
create index if not exists opportunities_stage_id_idx
  on public.opportunities (stage_id);

-- ---------------------------------------------------------------------------
-- Security L1 — the TRUNCATE guard function was executable by PUBLIC.
--
-- `create function` grants EXECUTE to PUBLIC by default; the W7 migration
-- never revoked it (unlike its sibling guards). Trigger invocation never checks
-- EXECUTE, so this narrows the surface with no behaviour change.
revoke all on function public.invoice_versions_block_truncate()
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- down (reversible) — run by hand on a scratch database to roll back. The up
-- migration rewrites no row, so reversal restores only schema/privileges.
--
--   drop trigger if exists opportunities_tenancy_guard on public.opportunities;
--   drop function if exists public.opportunities_tenancy_guard();
--   drop index if exists public.opportunities_client_id_idx;
--   drop index if exists public.opportunities_stage_id_idx;
--   -- restore the default PUBLIC EXECUTE grant revoked above:
--   grant execute on function public.invoice_versions_block_truncate() to public;
--   -- re-create app.assert_account_can_write() exactly as defined in
--   -- supabase/migrations/20261201000000_trial_invoice_cap.sql (no
--   -- `invoicly.workspace_seed` exemption);
--   -- re-create public.seed_workspace_pipeline_stages() exactly as defined in
--   -- supabase/migrations/20261204000005_pipeline.sql (no `set_config`).
-- ---------------------------------------------------------------------------
