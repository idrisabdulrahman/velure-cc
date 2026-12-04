-- M4 — per-invoice currency and the live rate captured at issue.
--
-- Each invoice's own `currency` is the money authority for that invoice. A
-- foreign-currency invoice captures a live NGN-per-unit rate when it is
-- committed to leave Draft; the NGN equivalent of any figure is derived from
-- that stored rate for reporting and tax only and is never a second authority.
-- No static/hardcoded rate exists anywhere after this migration.
--
-- This migration only ADDS schema. It rewrites no invoice row and captures no
-- rate by itself — the application captures the rate at issue and passes it in
-- (AGENTS.md §9: never silently regenerate an issued figure). Existing issued
-- invoices keep `exchange_rate = NULL`; the NGN reporting lens refuses to
-- invent a rate for them and reports them as unavailable.
--
-- Column semantics (all nullable; NGN needs no rate):
--   exchange_rate             NGN per ONE major unit of `currency`, > 0.
--   exchange_rate_source      the provider id, e.g. 'fawazahmed0/currency-api'.
--   exchange_rate_captured_at when the rate was captured.
--
-- REVERSIBLE: the down section at the bottom is commented, hand-run SQL. It
-- drops the constraint and the three columns and restores the M3
-- issued-invoice update guard verbatim. No existing invoice row is rewritten.
--
-- NOT APPLIED YET: applying this to the linked project is an explicit operator
-- step (AGENTS.md §13.5). It only adds schema; it changes no invoice by itself.

-- ---------------------------------------------------------------------------
-- 1. Captured-rate columns on the live invoice row.
alter table public.invoices
  add column if not exists exchange_rate numeric(20, 6) null,
  add column if not exists exchange_rate_source text null,
  add column if not exists exchange_rate_captured_at timestamptz null;

alter table public.invoices
  drop constraint if exists invoices_exchange_rate_positive;
alter table public.invoices
  add constraint invoices_exchange_rate_positive
  check (exchange_rate is null or exchange_rate > 0);

-- ---------------------------------------------------------------------------
-- 2. Recreate the C2/C3 issued-invoice update guard with the three captured
-- rate columns added to the immutable list. The body is the M3 body
-- (20261204000001_invoice_versions.sql) verbatim; the ONLY change is the three
-- new column names appended to `immutable_columns`, so a member cannot rewrite
-- the captured rate of an issued invoice directly outside the correction RPC.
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
    'exchange_rate',
    'exchange_rate_source',
    'exchange_rate_captured_at',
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
-- down (reversible) — run by hand to remove every object this migration adds.
-- No existing invoice row is rewritten by the up migration; dropping the three
-- columns therefore loses only the captured rate, never a money amount.
--
--   alter table public.invoices drop constraint if exists invoices_exchange_rate_positive;
--   alter table public.invoices
--     drop column if exists exchange_rate_captured_at,
--     drop column if exists exchange_rate_source,
--     drop column if exists exchange_rate;
--   -- re-create public.invoices_issued_guard_update() exactly as defined in
--   -- supabase/migrations/20261204000001_invoice_versions.sql (with the M3
--   -- immutable_columns list, i.e. without exchange_rate/_source/_captured_at).
-- ---------------------------------------------------------------------------
