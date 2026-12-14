-- Invoicly: never attempt trial lifecycle emails to non-deliverable addresses.
--
-- `list_due_trial_warnings` / `list_due_trial_lapsed` (20261201000001) select
-- recipients straight from `better_auth."user"`. A row whose address can never
-- receive mail — a reserved/example domain left behind by a seed or test
-- account — makes the sender reject the message BEFORE it is created, so the
-- idempotency marker is never written and the SAME row is retried on every
-- scheduler tick, forever (observed live: one `@example.com` seed owner, one
-- failed send every 10 minutes). The fix is pinned in the SELECT so a
-- non-deliverable address is simply never a candidate; no send is attempted.
--
-- Reserved names per RFC 2606 / RFC 6761, plus `.local`:
--   example.com, example.net, example.org, and any address under
--   .test, .example, .invalid, .localhost, .local.
--
-- Reversible: the `down` block restores the 20261201000001 definitions.

create or replace function public.is_deliverable_email(p_email text)
returns boolean
language sql
immutable
as $$
  select coalesce(p_email, '') ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
     and lower(coalesce(p_email, ''))
         !~ '@(example\.(com|net|org)|[^@]*\.(test|example|invalid|localhost|local))$';
$$;

comment on function public.is_deliverable_email(text) is
  'True when an address is syntactically complete and not under a reserved/example domain (RFC 2606/6761) that can never receive mail. Used to keep such rows out of the trial-lifecycle email sweeps.';

revoke all on function public.is_deliverable_email(text) from public, anon, authenticated;
grant execute on function public.is_deliverable_email(text) to service_role;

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
    and public.is_deliverable_email(u.email)
  order by e.trial_ends_at
  limit least(greatest(coalesce(p_limit, 5), 1), 50);
$$;

revoke all on function public.list_due_trial_warnings(integer, integer) from public, anon, authenticated;
grant execute on function public.list_due_trial_warnings(integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Trials whose clock has lapsed and whose notice has not been sent yet.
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
    and public.is_deliverable_email(u.email)
  order by e.trial_ends_at
  limit least(greatest(coalesce(p_limit, 5), 1), 50);
$$;

revoke all on function public.list_due_trial_lapsed(integer) from public, anon, authenticated;
grant execute on function public.list_due_trial_lapsed(integer) to service_role;

-- down (reversible) — restore the 20261201000001 definitions, which select
-- recipients with no domain filter:
--   create or replace function public.list_due_trial_warnings(integer, integer) ... (as in 20261201000001)
--   create or replace function public.list_due_trial_lapsed(integer)          ... (as in 20261201000001)
--   drop function if exists public.is_deliverable_email(text);
