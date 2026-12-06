-- Invoicly W7 / F1 — audit hardening: database + tenancy/security fixes.
--
-- Closes the database/security findings of the 2026-12-06 full-app audit
-- (docs/DECISIONS.md, "Full-app audit (4 reviewers): findings and the fix
-- wave"). Each section below names the finding it fixes.
--
--   H-2   the account read-only/trial-ceiling write guard
--         (`app.assert_account_can_write`, WP-1 + the trial cap) was never
--         attached to the M6a pipeline tables, so a lapsed or over-ceiling
--         owner could keep writing the board through PostgREST even though
--         the UI gate refused. Attached BEFORE INSERT/UPDATE here.
--   H-3   `workspaces_update` RLS admits `member`, so a member could rewrite
--         `owner_id` (ownership takeover) and owner-only columns such as
--         `ai_drafting_opt_in`. The UPDATE policy deliberately keeps admitting
--         a member because the workspace-settings writer
--         (`src/server/data/compliance.ts` `upsertWorkspaceSettings`, reached
--         from `/settings`) is a legitimate member write; the guard is
--         column-level instead: a non-owner may change neither `owner_id` nor
--         an owner-only column.
--   DB M-2 the pipeline migration claimed "even a service-role writer that
--         bypasses RLS cannot attach an opportunity to a foreign client or
--         stage", but `owner_id` and `converted_invoice_id` were not pinned.
--         The opportunities INSERT/UPDATE WITH CHECK now also pins `owner_id`
--         to a member of the same workspace and `converted_invoice_id` to an
--         invoice in the same workspace, next to the client/stage pins.
--   DB M-1 `invoice_versions` claims immutability "for any role, service-role
--         key included", but `grant all ... to service_role` handed it
--         TRUNCATE and only a row trigger (which never sees TRUNCATE) guarded
--         the table. The TRUNCATE grant is revoked and a BEFORE TRUNCATE
--         statement guard added, mirroring
--         20261018000000_einvoice_g1_invoice_audit_log_truncate_guard.sql.
--   Lows  the missing `opportunities(converted_invoice_id)` index; the
--         pipeline seed trigger function is revoked from PUBLIC like its
--         sibling trigger functions; `public.mint_invoice_token` no longer
--         returns a revoked token.
--
-- REVERSIBLE: the `down (reversible)` block at the bottom is commented,
-- hand-run SQL that restores the pre-W7 state. The up migration rewrites no
-- row; it only adds triggers, one index, polic(ies), a revoke and a replaced
-- function body.
--
-- NOT APPLIED YET: applying this to the linked project is an explicit operator
-- step (AGENTS.md §13.5).
--
-- VERIFIED LOCALLY: `pnpm typecheck` and the focused migration-contract suite
-- (`src/server/data/audit-hardening-migration.test.ts`) parse this file as
-- text. Running the real DDL requires `supabase db reset` on a scratch
-- database, which is deliberately out of scope for this lane (no live DB).

-- ---------------------------------------------------------------------------
-- H-2 — attach the account write guard to the M6a pipeline tables.
--
-- The WP-1 migration attaches `app.assert_account_can_write()` through an
-- explicit table/operation list; the pipeline tables (20261204000005) were
-- added later and missed it, so the board was the one user-writable surface a
-- lapsed/over-ceiling owner could still write through PostgREST. The guard
-- derives the tenant anchor from the row's `workspace_id`, which both tables
-- carry, and only gates the `authenticated` JWT role — service_role seeding,
-- the project-owner connection and the workspace-insert seed below pass.
--
-- No DELETE trigger: neither table grants DELETE or has a DELETE policy.
drop trigger if exists account_write_guard_pipeline_stages_insert on public.pipeline_stages;
create trigger account_write_guard_pipeline_stages_insert
  before insert on public.pipeline_stages
  for each row execute function app.assert_account_can_write();

drop trigger if exists account_write_guard_pipeline_stages_update on public.pipeline_stages;
create trigger account_write_guard_pipeline_stages_update
  before update on public.pipeline_stages
  for each row execute function app.assert_account_can_write();

drop trigger if exists account_write_guard_opportunities_insert on public.opportunities;
create trigger account_write_guard_opportunities_insert
  before insert on public.opportunities
  for each row execute function app.assert_account_can_write();

drop trigger if exists account_write_guard_opportunities_update on public.opportunities;
create trigger account_write_guard_opportunities_update
  before update on public.opportunities
  for each row execute function app.assert_account_can_write();

-- ---------------------------------------------------------------------------
-- H-3 — a member may not escalate to owner or write an owner-only column.
--
-- `workspaces_update` (20260815190830) admits owner|member; RLS WITH CHECK
-- cannot compare the OLD and NEW row, so it cannot express "same owner_id" or
-- "owner-only column unchanged". A BEFORE UPDATE trigger can. The account
-- guard already refuses an ownership transfer by a non-owner; this trigger
-- carries that same rule (so the hardening is self-contained even where the
-- WP-1 guard is not applied) and adds the owner-only column guard the audit
-- named (`ai_drafting_opt_in`, migration 20261204000004 — the M5 opt-in is
-- owner-only in the route and is made owner-only in the database here).
--
-- Member-writable settings (name, tax details, numbering, …) are unchanged:
-- the settings writer is a member write by design, so the table policy stays
-- member-admitting and only the owner-only surface is fenced.
create or replace function public.workspaces_owner_columns_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  -- The explicit owner-only column set. `ai_drafting_opt_in` is the M5 flag;
  -- extend here if another workspace column becomes owner-only.
  owner_only_columns constant text[] := array['ai_drafting_opt_in'];
  col text;
begin
  -- No end-user JWT: service_role, anon and the project-owner connection
  -- (account deletion, membership bootstrap) pass untouched.
  if coalesce(auth.role(), '') <> 'authenticated' then
    return new;
  end if;

  -- The current owner may change anything on their own workspace row.
  if old.owner_id = app.current_user_id() then
    return new;
  end if;

  -- A non-owner may never transfer workspace ownership.
  if new.owner_id is distinct from old.owner_id then
    raise exception 'WORKSPACE_OWNER_CHANGE_FORBIDDEN'
      using errcode = 'PT403',
            hint = 'Only the workspace owner can transfer ownership.';
  end if;

  -- A non-owner may never write an owner-only column.
  foreach col in array owner_only_columns loop
    if to_jsonb(new) ->> col is distinct from to_jsonb(old) ->> col then
      raise exception
        'WORKSPACE_OWNER_COLUMN_FORBIDDEN: workspace column % can only be changed by the workspace owner',
        col
        using errcode = 'PT403',
              hint = 'Only the workspace owner can change this setting.';
    end if;
  end loop;

  return new;
end;
$$;

revoke all on function public.workspaces_owner_columns_guard()
  from public, anon, authenticated;

drop trigger if exists workspaces_owner_columns_guard on public.workspaces;
create trigger workspaces_owner_columns_guard
  before update on public.workspaces
  for each row execute function public.workspaces_owner_columns_guard();

-- ---------------------------------------------------------------------------
-- DB M-2 — make the pipeline service-role tenancy claim true.
--
-- The M6a policies pinned `client_id`/`stage_id` to the opportunity's
-- workspace but left `owner_id` (a user id) and `converted_invoice_id` (an
-- invoice id) free, so a bypassing writer could cross-link tenants on those
-- columns. Recreated with the two additional same-workspace pins:
--   * `owner_id` is null or a member of the opportunity's workspace;
--   * `converted_invoice_id` is null or an invoice in the same workspace.
-- The membership sub-select is RLS-scoped for an authenticated caller (only
-- the caller's workspace members are visible), so a browser session can only
-- write its own user id; service_role bypasses RLS and may reference any
-- genuine member.
drop policy if exists opportunities_insert on public.opportunities;
create policy opportunities_insert
  on public.opportunities
  for insert
  to authenticated
  with check (
    exists (
      select 1 from public.workspace_members m
      where m.workspace_id = public.opportunities.workspace_id
        and m.user_id = app.current_user_id()
        and m.role in ('owner', 'member')
    )
    and exists (
      select 1 from public.clients c
      where c.id = public.opportunities.client_id
        and c.workspace_id = public.opportunities.workspace_id
    )
    and exists (
      select 1 from public.pipeline_stages s
      where s.id = public.opportunities.stage_id
        and s.workspace_id = public.opportunities.workspace_id
    )
    and (
      public.opportunities.owner_id is null
      or exists (
        select 1 from public.workspace_members o
        where o.workspace_id = public.opportunities.workspace_id
          and o.user_id = public.opportunities.owner_id
      )
    )
    and (
      public.opportunities.converted_invoice_id is null
      or exists (
        select 1 from public.invoices i
        where i.id = public.opportunities.converted_invoice_id
          and i.workspace_id = public.opportunities.workspace_id
      )
    )
  );

drop policy if exists opportunities_update on public.opportunities;
create policy opportunities_update
  on public.opportunities
  for update
  to authenticated
  using (app.is_workspace_member(workspace_id))
  with check (
    exists (
      select 1 from public.workspace_members m
      where m.workspace_id = public.opportunities.workspace_id
        and m.user_id = app.current_user_id()
        and m.role in ('owner', 'member')
    )
    and exists (
      select 1 from public.clients c
      where c.id = public.opportunities.client_id
        and c.workspace_id = public.opportunities.workspace_id
    )
    and exists (
      select 1 from public.pipeline_stages s
      where s.id = public.opportunities.stage_id
        and s.workspace_id = public.opportunities.workspace_id
    )
    and (
      public.opportunities.owner_id is null
      or exists (
        select 1 from public.workspace_members o
        where o.workspace_id = public.opportunities.workspace_id
          and o.user_id = public.opportunities.owner_id
      )
    )
    and (
      public.opportunities.converted_invoice_id is null
      or exists (
        select 1 from public.invoices i
        where i.id = public.opportunities.converted_invoice_id
          and i.workspace_id = public.opportunities.workspace_id
      )
    )
  );

-- ---------------------------------------------------------------------------
-- DB M-1 — invoice_versions TRUNCATE protection.
--
-- The immutability claim covers a direct DELETE for any role, but a row
-- trigger never fires on TRUNCATE, and `grant all ... to service_role` handed
-- service_role TRUNCATE. Strip every service_role table privilege and grant
-- back only SELECT/INSERT, then add the statement guard mirroring the
-- audit-log truncate guard for defense in depth.
--
-- The revoke does not break the `invoices` FK ON DELETE CASCADE: a cascade
-- delete executes with the FK's/table owner's privileges, never the invoking
-- role's, so it needs no service_role grant. Note that
-- public.invoice_audit_log is NOT a precedent for this revoke — it never
-- stripped service_role; it relies on its own BEFORE TRUNCATE statement
-- trigger alone, the same pattern added below.
revoke all on table public.invoice_versions from service_role;
grant select, insert on table public.invoice_versions to service_role;

create or replace function public.invoice_versions_block_truncate()
returns trigger
language plpgsql
as $$
begin
  raise exception
    'invoice_versions rows are immutable; TRUNCATE is not permitted (M3)'
    using errcode = 'insufficient_privilege';
end;
$$;

drop trigger if exists invoice_versions_block_truncate on public.invoice_versions;
create trigger invoice_versions_block_truncate
  before truncate on public.invoice_versions
  for each statement
  execute function public.invoice_versions_block_truncate();

-- ---------------------------------------------------------------------------
-- Lows.
--
-- 1. The missing FK index (audit: "missing FK index"). `converted_invoice_id`
--    is read by the `on delete set null` reverse lookup.
create index if not exists opportunities_converted_invoice_idx
  on public.opportunities (converted_invoice_id);

-- 2. The pipeline seed trigger function was left executable by PUBLIC unlike
--    its sibling trigger functions (`app.seed_account_entitlement` and the
--    other helpers). Trigger invocation never checks EXECUTE, so revoking it
--    narrows the surface with no behavior change.
revoke all on function public.seed_workspace_pipeline_stages()
  from public, anon, authenticated;

-- 3. `mint_invoice_token` returned an existing token unconditionally, so a row
--    whose link was revoked (`token_revoked_at` set) handed the caller a dead
--    public URL. A revoked token is now treated as absent: the RPC mints a
--    fresh token and clears the revocation, so it never returns a revoked
--    token and delivery never dead-ends. The rest of the body is carried
--    forward verbatim from 20261204000002_invoice_token_at_delivery.sql.
create or replace function public.mint_invoice_token(p_invoice_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice public.invoices%rowtype;
  v_owner text;
  v_token text;
  v_actor text := app.current_user_id();
begin
  if v_actor is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  select * into v_invoice
    from public.invoices
   where id = p_invoice_id
   for update;

  -- A missing invoice and a foreign invoice answer the same way (no oracle).
  if not found
    or v_invoice.deleted_at is not null
    or not app.is_workspace_member(v_invoice.workspace_id)
  then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;

  -- A read-only `viewer` is a member, so membership alone is not enough:
  -- minting a public link needs a role that may change the workspace.
  if not app.can_write_workspace(v_invoice.workspace_id) then
    raise exception 'ROLE_FORBIDDEN: your role in this workspace cannot create a public link'
      using errcode = '42501';
  end if;

  -- Idempotent ONLY for a live token: a revoked token is not handed back.
  if v_invoice.token is not null
     and btrim(v_invoice.token) <> ''
     and v_invoice.token_revoked_at is null
  then
    return v_invoice.token;
  end if;

  select w.owner_id into v_owner
    from public.workspaces w
   where w.id = v_invoice.workspace_id;

  if v_owner is null or not app.owner_has_delivery(v_owner) then
    raise exception 'CAPABILITY_REQUIRED: delivery is not included in this account''s plan'
      using errcode = 'PT403';
  end if;

  v_token := 'pub-' || gen_random_uuid()::text;

  -- Only this definer function may pass the issued-invoice content guard for a
  -- token mint. The flag is transaction-local and set only after the delivery
  -- check above; the RPC writes exactly `token` (+ `token_revoked_at` when a
  -- revoked token is being replaced).
  perform set_config('invoicly.invoice_correction', '1', true);

  update public.invoices
     set token = v_token,
         token_revoked_at = null,
         updated_at = now()
   where id = v_invoice.id;

  return v_token;
end;
$$;

revoke all on function public.mint_invoice_token(uuid)
  from public, anon, authenticated;
grant execute on function public.mint_invoice_token(uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- down (reversible) — run by hand on a scratch database to roll back. The up
-- migration rewrites no row, so reversal restores only schema/privileges.
--
--   drop trigger if exists invoice_versions_block_truncate on public.invoice_versions;
--   drop function if exists public.invoice_versions_block_truncate();
--   grant all on table public.invoice_versions to service_role;
--   drop trigger if exists account_write_guard_opportunities_update on public.opportunities;
--   drop trigger if exists account_write_guard_opportunities_insert on public.opportunities;
--   drop trigger if exists account_write_guard_pipeline_stages_update on public.pipeline_stages;
--   drop trigger if exists account_write_guard_pipeline_stages_insert on public.pipeline_stages;
--   drop trigger if exists workspaces_owner_columns_guard on public.workspaces;
--   drop function if exists public.workspaces_owner_columns_guard();
--   drop index if exists public.opportunities_converted_invoice_idx;
--   grant execute on function public.seed_workspace_pipeline_stages() to public;
--   -- re-create opportunities_insert / opportunities_update exactly as
--   -- defined in supabase/migrations/20261204000005_pipeline.sql (client_id
--   -- and stage_id pins only; no owner_id / converted_invoice_id pins);
--   -- re-create public.mint_invoice_token exactly as defined in
--   -- supabase/migrations/20261204000002_invoice_token_at_delivery.sql, i.e.
--   -- restore BOTH up differences: (a) return an existing token even when
--   -- `token_revoked_at` is set (unconditionally), and (b) drop the
--   -- `token_revoked_at = null` clear from the mint UPDATE — 20261204000002
--   -- writes only `token` and `updated_at`. The function's grants above are
--   -- the same before and after W7, so no ACL change is needed to reverse it
--   -- (create or replace preserves the ACL).
-- ---------------------------------------------------------------------------
