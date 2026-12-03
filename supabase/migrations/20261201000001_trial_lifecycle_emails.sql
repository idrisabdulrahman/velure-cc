-- Invoicly: trial lifecycle emails.
--
-- Two owner-facing notifications on top of the WP-1 trial ledger
-- (`20261127000000_account_entitlements.sql`):
--
--   1. a warning while the trial clock is still running (default: 3 days out),
--      sent once per clock;
--   2. a notice after the clock has lapsed, explaining that the account is
--      read-only and that automatic reminders and recurring drafts are paused.
--
-- Both are sent to the account OWNER (the trial clock is per owner), never to a
-- workspace's customers. Recipients come from `better_auth."user"`, exactly as
-- `list_due_renewals` does; this file adds no email storage of its own.
--
-- The reminder windows and idempotency markers mirror the paid-plan renewal
-- reminder: store the `trial_ends_at` VALUE for the warning (so a later clock
-- would warn again), and a timestamp for the lapse notice.
--
-- REVERSIBLE: the closing `down` block documents the rollback to run by hand on
-- a scratch database, matching the WP-1 file's style.
--
-- NOT APPLIED YET. Applying this to the linked project is an explicit operator
-- step (AGENTS.md §13.5). Applying it sends nothing by itself; the next
-- scheduler tick after the Worker deploy would begin sending.

alter table public.account_entitlements
  add column trial_reminder_sent_for timestamptz,
  add column trial_lapsed_notice_sent_at timestamptz;

comment on column public.account_entitlements.trial_reminder_sent_for is
  'The `trial_ends_at` value a pre-expiry warning was already sent for. Store the VALUE (never the send time): the job has sent for this clock when this is >= `trial_ends_at`.';
comment on column public.account_entitlements.trial_lapsed_notice_sent_at is
  'When the post-lapse notice was sent. Null means the lapse has not been announced yet; a non-null value is never cleared.';

-- The warning and lapse sweeps each look at a narrow slice: live trials whose
-- clock ends soon, and trials whose clock has already ended. The write-guard
-- primary-key lookup is unaffected; this index only serves the once-a-day job.
create index account_entitlements_trial_lifecycle_idx
  on public.account_entitlements (trial_ends_at)
  where status = 'trial';

-- ---------------------------------------------------------------------------
-- Live trials whose clock ends inside the window and that have not been warned
-- for this clock.
create or replace function public.list_due_trial_warnings(
  p_days integer default 3,
  p_limit integer default 5
)
returns table (
  owner_id text,
  email text,
  trial_ends_at timestamptz,
  issued_invoice_count integer
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    e.owner_id,
    u.email,
    e.trial_ends_at,
    app.owner_issued_invoice_count(e.owner_id)
  from public.account_entitlements e
  join better_auth."user" u on u.id = e.owner_id
  where e.status = 'trial'
    and e.trial_ends_at > now()
    and e.trial_ends_at <= now() + make_interval(
      days => least(greatest(coalesce(p_days, 3), 1), 30)
    )
    and (
      e.trial_reminder_sent_for is null
      or e.trial_reminder_sent_for < e.trial_ends_at
    )
  order by e.trial_ends_at
  limit least(greatest(coalesce(p_limit, 5), 1), 50);
$$;

revoke all on function public.list_due_trial_warnings(integer, integer) from public, anon, authenticated;
grant execute on function public.list_due_trial_warnings(integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Trials whose clock has lapsed and whose notice has not been sent yet. A paid
-- or internal row is deliberately excluded: the lapse of a free trial is the
-- only transition this announces.
create or replace function public.list_due_trial_lapsed(
  p_limit integer default 5
)
returns table (
  owner_id text,
  email text,
  trial_ends_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    e.owner_id,
    u.email,
    e.trial_ends_at
  from public.account_entitlements e
  join better_auth."user" u on u.id = e.owner_id
  where e.status = 'trial'
    and e.trial_ends_at <= now()
    and e.trial_lapsed_notice_sent_at is null
  order by e.trial_ends_at
  limit least(greatest(coalesce(p_limit, 5), 1), 50);
$$;

revoke all on function public.list_due_trial_lapsed(integer) from public, anon, authenticated;
grant execute on function public.list_due_trial_lapsed(integer) to service_role;

-- ---------------------------------------------------------------------------
-- down (reversible) — run by hand on a scratch database to roll back.
--
--   drop function if exists public.list_due_trial_lapsed(integer);
--   drop function if exists public.list_due_trial_warnings(integer, integer);
--   drop index if exists public.account_entitlements_trial_lifecycle_idx;
--   alter table public.account_entitlements
--     drop column if exists trial_lapsed_notice_sent_at,
--     drop column if exists trial_reminder_sent_for;
