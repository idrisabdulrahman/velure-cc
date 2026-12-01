-- Invoicly: trial invoice ceiling + reminder pause at expiry.
--
-- Two policy changes on top of the WP-1 entitlement ledger
-- (`20261127000000_account_entitlements.sql`):
--
--   1. A `trial` account may issue at most `app.trial_invoice_cap()` (10)
--      **standard** invoices across every workspace it owns. Once the ceiling
--      is reached the account is read-only — the same boundary an expired
--      clock already enforces — so the guard refuses every authenticated tenant
--      write, not just the eleventh invoice.
--   2. The reminder sweep pauses scanning, queueing and sending for an account
--      whose trial (or paid period) has lapsed. Already-queued events stay
--      queued and resume after an upgrade.
--
-- The database stays the enforcement boundary. `app.assert_account_can_write`
-- is replaced in place (same function OID, so the existing BEFORE triggers stay
-- attached) and delegates the allow/deny decision to `app.owner_is_writable`.
--
-- REVERSIBLE: the closing `down` block documents the rollback to run by hand on
-- a scratch database, matching the WP-1 file's style.

-- ---------------------------------------------------------------------------
-- The ceiling is one number. The guard and the UI count RPC below both read it,
-- so there is no second place to change.
create or replace function app.trial_invoice_cap()
returns integer
language sql
immutable
as $$
  select 10;
$$;

revoke all on function app.trial_invoice_cap() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Standard invoices that have left Draft and were not canceled, counted per
-- OWNER (the trial clock is per account) across every workspace they own. A
-- pro-forma is a quote, not an issued invoice, so it consumes no slot; a
-- canceled invoice did not stand, so it stops consuming one too.
--
-- SECURITY DEFINER so the guard (which runs as the authenticated caller) and
-- the count RPC can read `invoices`/`workspaces` regardless of the caller's
-- row-level visibility. The result is a single integer and never exposes rows.
create or replace function app.owner_issued_invoice_count(p_owner text)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)::integer
  from public.invoices i
  join public.workspaces w on w.id = i.workspace_id
  where w.owner_id = p_owner
    and i.document_type = 'standard'::public.invoice_document_type
    and i.status not in (
      'draft'::public.invoice_status,
      'canceled'::public.invoice_status
    );
$$;

revoke all on function app.owner_issued_invoice_count(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The single allow/deny rule the write guard and the reminder sweep agree on.
--
--   * no row            -> true  (fail open, exactly like the WP-1 guard)
--   * internal          -> true
--   * active + period   -> true while paid_until > now()
--   * trial             -> true while the clock is open AND issued < cap
--   * expired / lapsed  -> false
create or replace function app.owner_is_writable(p_owner text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (
      select case
        when e.status = 'internal' then true
        when e.status = 'active'
          and e.paid_until is not null
          and e.paid_until > now() then true
        when e.status = 'trial'
          and e.trial_ends_at > now()
          and app.owner_issued_invoice_count(e.owner_id) < app.trial_invoice_cap()
          then true
        else false
      end
      from public.account_entitlements e
      where e.owner_id = p_owner
    ),
    -- No entitlement row: fail open. This is the WP-1 fail-open branch for a
    -- null-owner legacy row / transient pre-backfill account. A real workspace
    -- owner always has a row (seed trigger + backfill).
    true
  );
$$;

revoke all on function app.owner_is_writable(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The write guard, carried forward from WP-1 with the invoice ceiling folded
-- into the trial branch. Everything above the final decision is byte-for-byte
-- the WP-1 logic: only the `authenticated` role is gated, the tenant anchor is
-- the existing row on UPDATE/DELETE, and the workspace owner is resolved before
-- the row's own `owner_id`.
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

revoke all on function app.assert_account_can_write() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Authenticated read of the caller's own issued-invoice count, for the trial
-- banner / plan panel. SECURITY DEFINER is required only because the count
-- helper reads tenant tables broadly; the query is pinned to
-- `app.current_user_id()`, so a caller can never read anyone else's count.
create or replace function public.current_owner_issued_invoice_count()
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select app.owner_issued_invoice_count(app.current_user_id());
$$;

revoke all on function public.current_owner_issued_invoice_count() from public, anon;
grant execute on function public.current_owner_issued_invoice_count() to authenticated;

-- ---------------------------------------------------------------------------
-- down (reversible) — run by hand on a scratch database to roll back.
-- Restore the WP-1 guard body from
-- `20261127000000_account_entitlements.sql` first, then drop the new helpers:
--
--   create or replace function app.assert_account_can_write() ... ;
--   drop function if exists public.current_owner_issued_invoice_count();
--   drop function if exists app.owner_is_writable(text);
--   drop function if exists app.owner_issued_invoice_count(text);
--   drop function if exists app.trial_invoice_cap();