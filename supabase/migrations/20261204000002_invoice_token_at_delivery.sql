-- M2-2 (delivery gate): the public token is minted at FIRST DELIVERY, not at
-- creation. A workspace that cannot deliver (Free, including a live trial) must
-- not be able to hand out a live public page, so a new invoice is stored with
-- NO token until a delivery surface that passed `requireCapability(...,
-- "delivery")` mints one.
--
-- Existing rows are untouched: they keep their token byte-for-byte, and the
-- public page, the public API and the token download stay reachable at every
-- tier (including a lapse). `unique (token)` allows any number of NULLs in
-- Postgres, so token-less rows coexist with the existing constraint.
--
-- A token can also be minted AFTER the invoice is issued (e.g. "mark as sent"
-- recorded an off-app delivery while the account was Free, then the account
-- upgraded). `token` is a C2 immutable column once `invoice_is_issued` is true,
-- so a direct UPDATE is forbidden. `public.mint_invoice_token` below is the
-- sanctioned write path: SECURITY DEFINER, role-checked (owner|member; a
-- read-only viewer is refused), delivery-checked in SQL, and it reuses M3's
-- documented transaction-local correction passthrough
-- (`invoicly.invoice_correction`) that the C2 trigger already recognises.
--
-- Reversible: the down section backfills a token for every token-less row
-- before restoring NOT NULL (the backfill is what makes the down safe on live
-- data), and drops the RPC/helper. Run it only as a deliberate rollback.

alter table public.invoices alter column token drop not null;

-- ---------------------------------------------------------------------------
-- 1. The SQL mirror of `hasCapability({...}, "delivery")`.
--
--   * internal                        -> true
--   * active + starter/pro + period   -> true while paid_until > now()
--   * trial / expired / free / null   -> false
--   * missing row                     -> false (fail closed, unlike the write
--                                        guard's fail-open for un-provisioned)
--
-- SECURITY DEFINER so the member calling the RPC can read the workspace OWNER's
-- entitlement row; revoked from every end-user role so only definer functions
-- reach it. Keep in step with src/lib/entitlement.ts.
create or replace function app.owner_has_delivery(p_owner text)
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
          and e.plan in ('starter', 'pro')
          and e.paid_until is not null
          and e.paid_until > now() then true
        else false
      end
      from public.account_entitlements e
      where e.owner_id = p_owner
    ),
    false
  );
$$;

revoke all on function app.owner_has_delivery(text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. The ONE issued-row token write.
--
-- An invoice that leaves Draft without a token (a Free owner recording an
-- off-app send) would otherwise be permanently unreachable, because the C2
-- guard refuses `token` writes once `invoice_is_issued` is true. This RPC is the
-- sanctioned path: it locks the row, checks membership and the workspace
-- owner's delivery capability, and writes only `token` (plus `updated_at`)
-- inside the documented correction passthrough. It returns the existing token
-- unchanged when one is already present, so it is idempotent.
--
-- The capability check is here, not only in TypeScript, so a browser that calls
-- the RPC directly still cannot obtain a link on a Free account.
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
  -- minting a public link needs a role that may change the workspace. The
  -- helper is defined in 20261204000001 (the correction/grace-delete slice).
  if not app.can_write_workspace(v_invoice.workspace_id) then
    raise exception 'ROLE_FORBIDDEN: your role in this workspace cannot create a public link'
      using errcode = '42501';
  end if;

  if v_invoice.token is not null and btrim(v_invoice.token) <> '' then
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
  -- check above; the RPC writes exactly one content column (`token`).
  perform set_config('invoicly.invoice_correction', '1', true);

  update public.invoices
     set token = v_token,
         updated_at = now()
   where id = v_invoice.id;

  return v_token;
end;
$$;

revoke all on function public.mint_invoice_token(uuid)
  from public, anon, authenticated;
grant execute on function public.mint_invoice_token(uuid)
  to authenticated, service_role;

-- down (reversible): drop the RPC/helper, backfill then restore NOT NULL.
-- drop function if exists public.mint_invoice_token(uuid);
-- drop function if exists app.owner_has_delivery(text);
-- update public.invoices
--   set token = 'pub-' || gen_random_uuid()::text
--   where token is null;
-- alter table public.invoices alter column token set not null;