-- M3 — versioned corrections and the grace delete.
--
-- A sent invoice is never silently rewritten. Correcting it in place creates a
-- new immutable version: the pre-edit document is preserved verbatim and the
-- live row becomes the next version at the same public link. The versions are
-- workspace-only (RLS); the public link exposes only the CURRENT version number
-- and its corrected-at date, never the superseded documents.
--
-- Two server-only RPCs own the atomic writes:
--   * public.correct_invoice(...)     — lock row, snapshot old version, apply
--                                        the edit, snapshot the new version,
--                                        bump current_version. SECURITY DEFINER
--                                        and role-checked (owner|member; a
--                                        read-only viewer is refused).
--   * public.grace_delete_invoice(...) — hard delete ONLY an issued invoice
--                                        with no delivery event inside the grace
--                                        window. SECURITY DEFINER and
--                                        role-checked (owner|member). Drafts/
--                                        canceled invoices keep their existing
--                                        delete.
--
-- The C2/C3 guards (20261020000001) are recreated here with two
-- transaction-local flags the RPCs set:
--   invoicly.invoice_correction=1   lets the correction RPC write content columns;
--   invoicly.invoice_grace_delete=1 lets the grace-delete RPC remove one issued row.
-- The flags are transaction-scoped and can only be set inside these definer
-- functions, so a browser session cannot forge a bypass.
--
-- New money is never recomputed by the database. The OLD version is stored as
-- `to_jsonb(<locked row>)`, i.e. exactly the stored money the buyer saw. The
-- NEW state is computed by the application from the STORED tax settings (never
-- today's rate) and passed in.
--
-- REVERSIBLE: the down section at the bottom is commented, hand-run SQL. It
-- drops every object this file adds and restores the two C2/C3 guard bodies
-- verbatim. No existing invoice row is rewritten.
--
-- NOT APPLIED YET: applying this to the linked project is an explicit operator
-- step (AGENTS.md §13.5). It only adds schema; it changes no invoice by itself.

-- ---------------------------------------------------------------------------
-- 1. Version bookkeeping on the live invoice row.
-- `current_version` defaults to 1 so every existing invoice keeps working and
-- the derived status is unchanged. `corrected_at` is NULL until a correction.
alter table public.invoices
  add column if not exists current_version integer not null default 1,
  add column if not exists corrected_at timestamptz null;

alter table public.invoices
  drop constraint if exists invoices_current_version_positive;
alter table public.invoices
  add constraint invoices_current_version_positive
  check (current_version >= 1);

-- ---------------------------------------------------------------------------
-- 2. Immutable per-invoice version table.
-- `document` is the full raw invoice row snapshot (jsonb), so the money the
-- buyer saw at that version is preserved exactly and can be re-mapped by the
-- application without recomputation.
create table if not exists public.invoice_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  invoice_id uuid not null references public.invoices (id) on delete cascade,
  version integer not null check (version >= 1),
  document jsonb not null,
  reason text not null check (btrim(reason) <> ''),
  actor_id text not null check (btrim(actor_id) <> ''),
  actor_type text not null check (actor_type in ('user', 'system')),
  created_at timestamptz not null default now(),
  constraint invoice_versions_invoice_version_unique unique (invoice_id, version)
);

-- The live correction reads/lists versions newest-first for one invoice; the
-- workspace filter backs the RLS policy and the admin/export reads.
create index if not exists invoice_versions_invoice_idx
  on public.invoice_versions (invoice_id, version desc);
create index if not exists invoice_versions_workspace_created_idx
  on public.invoice_versions (workspace_id, created_at desc);

alter table public.invoice_versions enable row level security;

-- Server-only writes: authenticated members keep SELECT; INSERT comes only
-- from the SECURITY DEFINER correction RPC, and no UPDATE/DELETE path exists
-- in application code. The FK cascade from invoices is the only delete.
revoke all on table public.invoice_versions from public, anon, authenticated;
grant select on table public.invoice_versions to authenticated;
grant all on table public.invoice_versions to service_role;

create policy invoice_versions_member_select
  on public.invoice_versions
  for select
  to authenticated
  using (app.is_workspace_member(workspace_id));

-- Immutability: a version row can never be rewritten. A direct DELETE (any
-- role, service-role key included) is refused; the nested delete issued by the
-- invoices FK ON DELETE CASCADE (account deletion or the grace-delete RPC)
-- passes, exactly like the audit-log delete guard (20261017000000).
create or replace function public.invoice_versions_immutable()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'invoice_versions rows are immutable; updates are not permitted (M3)'
      using errcode = 'insufficient_privilege';
  end if;
  if pg_trigger_depth() <= 1 then
    raise exception 'invoice_versions rows are immutable; deletes are not permitted (M3)'
      using errcode = 'insufficient_privilege';
  end if;
  return old;
end;
$$;

drop trigger if exists invoice_versions_immutable on public.invoice_versions;
create trigger invoice_versions_immutable
  before update or delete on public.invoice_versions
  for each row
  execute function public.invoice_versions_immutable();

-- ---------------------------------------------------------------------------
-- 3. Recreate the C2/C3 update guard with the correction passthrough.
-- The original body is preserved verbatim below the flag check; the only
-- additions are (a) the transaction-local correction flag and (b) the two new
-- bookkeeping columns, which stay immutable outside the RPC so a member cannot
-- rewrite the public version marker directly.
create or replace function public.invoices_issued_guard_update()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  col text;
  immutable_columns constant text[] := array[
    'token',
    'document_type',
    'shipment_details',
    'invoice_number',
    'customer_id',
    'customer_name',
    'logo_url',
    'customer_po_number',
    'currency',
    'invoice_type',
    'invoice_size',
    'date_format',
    'payment_terms_days',
    'template',
    'template_settings',
    'top_block',
    'bottom_block',
    'issue_date',
    'due_date',
    'payment_details',
    'payment_link',
    'payment_provider',
    'notes',
    'internal_notes',
    'line_items',
    'compliance',
    'fiscalization',
    'scheduled_at',
    'schedule_version',
    'finalized_at',
    'workspace_id',
    'user_id',
    'created_at',
    'current_version',
    'corrected_at'
  ];
  forward_only_columns constant text[] := array[
    'delivered_at',
    'paid_at',
    'payment_reference',
    'canceled_at',
    'deleted_at'
  ];
  lifecycle_keys constant text[] := array[
    'sentAt',
    'emailDeliveredAt',
    'paymentReceivedAt'
  ];
begin
  if not public.invoice_is_issued(old) then
    return new;
  end if;

  -- M3: the correction RPC already locked and re-read the row. Without this
  -- transaction-local flag, any issued-invoice content edit is refused.
  if current_setting('invoicly.invoice_correction', true) = '1' then
    return new;
  end if;

  foreach col in array immutable_columns loop
    if to_jsonb(new) ->> col is distinct from to_jsonb(old) ->> col then
      raise exception
        'Issued invoice % is immutable; column % cannot be changed (C2).',
        old.id, col
        using errcode = 'insufficient_privilege';
    end if;
  end loop;

  foreach col in array forward_only_columns loop
    if to_jsonb(old) ->> col is not null
      and to_jsonb(new) ->> col is distinct from to_jsonb(old) ->> col
    then
      raise exception
        'Issued invoice % keeps its history; column % cannot be changed once set (C2).',
        old.id, col
        using errcode = 'insufficient_privilege';
    end if;
  end loop;

  if coalesce(new.payment_amount, 0) < coalesce(old.payment_amount, 0) then
    raise exception
      'Issued invoice % keeps its money history; payment_amount cannot decrease (C2).',
      old.id
      using errcode = 'insufficient_privilege';
  end if;

  if old.status = 'paid'
    and new.status is distinct from old.status
    and new.status <> 'canceled'
  then
    raise exception
      'Issued invoice % is paid; its status can only stay paid or become canceled (C2).',
      old.id
      using errcode = 'insufficient_privilege';
  end if;

  foreach col in array lifecycle_keys loop
    if coalesce(old.lifecycle ->> col, '') <> ''
      and coalesce(new.lifecycle ->> col, '') = ''
    then
      raise exception
        'Issued invoice % keeps its history; lifecycle.% cannot be removed (C2).',
        old.id, col
        using errcode = 'insufficient_privilege';
    end if;
  end loop;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Recreate the C2/C3 delete guard with the grace-delete passthrough.
create or replace function public.invoices_issued_guard_delete()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if pg_trigger_depth() <= 1
    and public.invoice_is_issued(old)
    and current_setting('invoicly.invoice_grace_delete', true) is distinct from '1'
  then
    raise exception
      'Issued invoice % cannot be deleted; cancel it instead (C3).',
      old.id
      using errcode = 'insufficient_privilege';
  end if;
  return old;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. The ONE grace-delete window. The application mirrors this value in
-- INVOICE_GRACE_DELETE_WINDOW_MS (src/features/invoices/versions.ts); the
-- migration contract test keeps the two in lockstep. This function is the
-- enforcement authority because a browser could call any granted RPC
-- directly, so the window cannot be a caller parameter.
create or replace function app.invoice_grace_delete_window()
returns interval
language sql
immutable
set search_path = pg_catalog
as $$
  select interval '24 hours';
$$;

revoke all on function app.invoice_grace_delete_window() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5b. The shared role gate for the three definer write RPCs (this file's
-- correct/grace-delete and `public.mint_invoice_token` in
-- 20261204000002). `app.is_workspace_member` admits a read-only `viewer`, so
-- membership alone is not enough to rewrite an issued invoice or mint its
-- public link. One helper keeps the owner|member rule identical everywhere,
-- mirroring the RLS WITH CHECK used by the pipeline tables. SECURITY DEFINER
-- (like `is_workspace_member`) and revoked from every end-user role: only the
-- definer functions reach it, so a browser cannot call it directly.
create or replace function app.can_write_workspace(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, app
as $$
  select exists (
    select 1
    from public.workspace_members as membership
    where membership.workspace_id = ws
      and membership.user_id = app.current_user_id()
      and membership.role in ('owner', 'member')
  );
$$;

revoke all on function app.can_write_workspace(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. The correction transaction. One SECURITY DEFINER call so a partial write
-- is impossible: materialise the locked current row as its version, apply the
-- supplied new state, append the new version, bump the marker.
--
-- `p_new_state` carries the editable columns only (snake_case). Money fields
-- (`line_items`, `compliance`) are whatever the application derived from the
-- STORED tax settings; the number, currency, document type, tenant and customer
-- link are deliberately not writable here.
create or replace function public.correct_invoice(
  p_invoice_id uuid,
  p_reason text,
  p_new_state jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice public.invoices%rowtype;
  v_new_snapshot jsonb;
  v_actor text := app.current_user_id();
  v_version integer;
  v_new_version integer;
begin
  if v_actor is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'A correction reason is required' using errcode = '22004';
  end if;
  if p_new_state is null
    or p_new_state -> 'line_items' is null
    or p_new_state -> 'compliance' is null
  then
    raise exception 'The corrected line items and compliance snapshot are required'
      using errcode = '22004';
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
  -- rewriting an issued invoice needs a role that may change the workspace.
  if not app.can_write_workspace(v_invoice.workspace_id) then
    raise exception 'ROLE_FORBIDDEN: your role in this workspace cannot correct an issued invoice'
      using errcode = '42501';
  end if;

  if not public.invoice_is_issued(v_invoice) then
    raise exception 'INVOICE_NOT_ISSUED: only issued invoices are corrected by version'
      using errcode = 'PT409';
  end if;

  v_version := greatest(coalesce(v_invoice.current_version, 1), 1);

  -- Preserve the pre-edit document exactly as it is stored (money included).
  -- ON CONFLICT keeps the earliest captured version if a previous call
  -- materialised it already.
  insert into public.invoice_versions (
    workspace_id, invoice_id, version, document, reason, actor_id, actor_type
  )
  values (
    v_invoice.workspace_id,
    v_invoice.id,
    v_version,
    to_jsonb(v_invoice),
    btrim(p_reason),
    v_actor,
    'user'
  )
  on conflict (invoice_id, version) do nothing;

  v_new_version := v_version + 1;

  -- Only this definer function may pass the issued-invoice content guard.
  perform set_config('invoicly.invoice_correction', '1', true);

  update public.invoices
     set customer_name = coalesce(p_new_state ->> 'customer_name', v_invoice.customer_name),
         customer_po_number = nullif(btrim(p_new_state ->> 'customer_po_number'), ''),
         issue_date = coalesce((p_new_state ->> 'issue_date')::date, v_invoice.issue_date),
         due_date = coalesce((p_new_state ->> 'due_date')::date, v_invoice.due_date),
         payment_details = nullif(btrim(p_new_state ->> 'payment_details'), ''),
         payment_link = nullif(btrim(p_new_state ->> 'payment_link'), ''),
         notes = p_new_state -> 'notes',
         internal_notes = nullif(btrim(p_new_state ->> 'internal_notes'), ''),
         template_settings = p_new_state -> 'template_settings',
         line_items = p_new_state -> 'line_items',
         compliance = p_new_state -> 'compliance',
         current_version = v_new_version,
         corrected_at = now(),
         updated_at = now()
   where id = v_invoice.id
  returning to_jsonb(invoices.*) into v_new_snapshot;

  insert into public.invoice_versions (
    workspace_id, invoice_id, version, document, reason, actor_id, actor_type
  )
  values (
    v_invoice.workspace_id,
    v_invoice.id,
    v_new_version,
    v_new_snapshot,
    btrim(p_reason),
    v_actor,
    'user'
  );

  return jsonb_build_object(
    'version', v_new_version,
    'correctedAt', now()
  );
end;
$$;

revoke all on function public.correct_invoice(uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.correct_invoice(uuid, text, jsonb)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. The grace delete. Only an issued invoice with NO delivery evidence and an
-- issue time inside the window may be hard-deleted. Everything else raises a
-- stable code the application maps to a clear refusal. Audit rows live in a
-- different table and are never deleted by this path.
create or replace function public.grace_delete_invoice(p_invoice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice public.invoices%rowtype;
  v_actor text := app.current_user_id();
  v_issued_at timestamptz;
  v_has_delivery boolean;
  v_has_payment boolean;
begin
  if v_actor is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  select * into v_invoice
    from public.invoices
   where id = p_invoice_id
   for update;

  if not found
    or v_invoice.deleted_at is not null
    or not app.is_workspace_member(v_invoice.workspace_id)
  then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;

  -- A read-only `viewer` is a member, so membership alone is not enough:
  -- grace-deleting an issued invoice needs a role that may change it.
  if not app.can_write_workspace(v_invoice.workspace_id) then
    raise exception 'ROLE_FORBIDDEN: your role in this workspace cannot delete an issued invoice'
      using errcode = '42501';
  end if;

  if not public.invoice_is_issued(v_invoice) then
    raise exception 'INVOICE_DELETE_NOT_ISSUED: this path is only for issued invoices'
      using errcode = 'PT409';
  end if;

  -- The delivery evidence is the `invoice_delivery_events` row itself, exactly
  -- as the M3 decision records it: a marked-sent invoice whose email never
  -- produced an event is still never-delivered.
  select exists (
    select 1 from public.invoice_delivery_events e
    where e.invoice_id = v_invoice.id
  ) into v_has_delivery;
  if v_has_delivery then
    raise exception 'INVOICE_DELETE_DELIVERED: a delivered invoice cannot be deleted; cancel or correct it'
      using errcode = 'PT409';
  end if;

  select exists (
    select 1 from public.payment_transactions p where p.invoice_id = v_invoice.id
  ) or exists (
    select 1 from public.payment_charges c where c.invoice_id = v_invoice.id
  ) into v_has_payment;
  if v_has_payment or coalesce(v_invoice.payment_amount, 0) > 0 then
    raise exception 'INVOICE_DELETE_HAS_PAYMENTS: an invoice with payments cannot be deleted'
      using errcode = 'PT409';
  end if;

  v_issued_at := coalesce(v_invoice.finalized_at, v_invoice.created_at);
  if v_issued_at is null
    or now() - v_issued_at > app.invoice_grace_delete_window()
  then
    raise exception 'INVOICE_DELETE_WINDOW_EXPIRED: the grace window to delete this invoice has passed; cancel or correct it'
      using errcode = 'PT409';
  end if;

  -- Only this definer function may pass the issued-invoice delete guard.
  perform set_config('invoicly.invoice_grace_delete', '1', true);

  delete from public.invoices where id = v_invoice.id;

  return jsonb_build_object('deleted', true, 'invoiceId', v_invoice.id);
end;
$$;

revoke all on function public.grace_delete_invoice(uuid)
  from public, anon, authenticated;
grant execute on function public.grace_delete_invoice(uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. Public share-token RPC: identical to the quote-lifecycle body
-- (20261108000010) plus the CURRENT version marker and corrected-at date.
-- Superseded version rows are never exposed here.
create or replace function public.public_invoice_by_token(input_token text)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'countryCode', w.country_code,
    'invoice', jsonb_build_object(
      'id', i.id,
      'token', i.token,
      'document_type', i.document_type,
      'shipment_details', i.shipment_details,
      'invoice_number', i.invoice_number,
      'customer_name', i.customer_name,
      'logo_url', i.logo_url,
      'customer_po_number', i.customer_po_number,
      'currency', i.currency,
      'invoice_type', i.invoice_type,
      'invoice_size', i.invoice_size,
      'date_format', i.date_format,
      'payment_terms_days', i.payment_terms_days,
      'template', i.template,
      'issue_date', i.issue_date,
      'due_date', i.due_date,
      'status', i.status,
      'payment_amount', i.payment_amount,
      'delivered_at', i.delivered_at,
      'canceled_at', i.canceled_at,
      'payment_details', i.payment_details,
      'payment_link', i.payment_link,
      'payment_provider', i.payment_provider,
      'paid_at', i.paid_at,
      'payment_reference', i.payment_reference,
      'finalized_at', i.finalized_at,
      'scheduled_at', i.scheduled_at,
      'schedule_version', i.schedule_version,
      'notes', i.notes,
      'line_items', i.line_items,
      'template_settings', i.template_settings,
      'top_block', i.top_block,
      'bottom_block', i.bottom_block,
      'compliance', i.compliance,
      'fiscalization', i.fiscalization,
      'lifecycle', i.lifecycle,
      'quote_status', i.quote_status,
      'quote_sent_at', i.quote_sent_at,
      'quote_accepted_at', i.quote_accepted_at,
      'current_version', i.current_version,
      'corrected_at', i.corrected_at,
      'created_at', i.created_at,
      'updated_at', i.updated_at
    )
  )
  from public.invoices i
  join public.workspaces w on w.id = i.workspace_id
  where i.token = input_token
    and i.deleted_at is null
    and i.canceled_at is null
    and i.token_revoked_at is null;
$$;

revoke execute on function public.public_invoice_by_token(text)
  from public, anon, authenticated;
grant execute on function public.public_invoice_by_token(text) to service_role;

-- ---------------------------------------------------------------------------
-- 9. Audit taxonomy gains `invoice.correct` so a correction has its own action
-- instead of overloading invoice.edit. Mirrored in INVOICE_AUDIT_ACTIONS.
alter table public.invoice_audit_log
  drop constraint if exists invoice_audit_log_action_check;

alter table public.invoice_audit_log
  add constraint invoice_audit_log_action_check check (action in (
    'invoice.create',
    'invoice.edit',
    'invoice.send',
    'invoice.cancel',
    'invoice.export',
    'invoice.delete',
    'invoice.correct'
  ));

-- ---------------------------------------------------------------------------
-- down (reversible) — run by hand to remove every object this migration adds.
-- No existing invoice row is rewritten by the up migration; dropping the two
-- columns therefore loses only M3's own bookkeeping and version rows.
--
--   alter table public.invoice_audit_log drop constraint if exists invoice_audit_log_action_check;
--   alter table public.invoice_audit_log add constraint invoice_audit_log_action_check check (action in (
--     'invoice.create','invoice.edit','invoice.send','invoice.cancel','invoice.export','invoice.delete'
--   )) not valid;
--   -- re-create public.public_invoice_by_token exactly as defined in
--   -- supabase/migrations/20261108000010_quote_lifecycle.sql (no version fields).
--   drop function if exists public.grace_delete_invoice(uuid);
--   drop function if exists public.correct_invoice(uuid, text, jsonb);
--   drop function if exists app.can_write_workspace(uuid);
--   drop function if exists app.invoice_grace_delete_window();
--   drop trigger if exists invoice_versions_immutable on public.invoice_versions;
--   drop function if exists public.invoice_versions_immutable();
--   drop table if exists public.invoice_versions;
--   alter table public.invoices drop constraint if exists invoices_current_version_positive;
--   alter table public.invoices
--     drop column if exists corrected_at,
--     drop column if exists current_version;
--   -- re-create public.invoices_issued_guard_update() and
--   -- public.invoices_issued_guard_delete() exactly as defined in
--   -- supabase/migrations/20261020000001_einvoice_c2_c3_invoice_lock_guard.sql.
-- ---------------------------------------------------------------------------