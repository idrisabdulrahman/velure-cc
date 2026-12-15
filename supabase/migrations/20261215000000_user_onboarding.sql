-- Invoicly: durable per-user onboarding state.
--
-- The first-run tour and the "Get started" checklist previously recorded their
-- "seen"/"dismissed" state ONLY in browser localStorage. Signing in on a new
-- browser (or after clearing storage) therefore re-prompted an account the user
-- had held for a long time — the client had no server record to consult.
--
-- This is the server record: the client hydrates from it before deciding to
-- auto-start anything, and writes through when the tour is shown or the
-- checklist is dismissed.
--
-- Server-owned: `/api/onboarding` derives the user id from the verified session
-- and reads/writes with the service-role client, so RLS is enabled with NO
-- client grants and no policies (same posture as `invoice_audit_log`).

create table public.user_onboarding (
  user_id text primary key,
  tour_seen_at timestamptz,
  checklist_dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.user_onboarding enable row level security;
revoke all on table public.user_onboarding from public, anon, authenticated;
grant select, insert, update on table public.user_onboarding to service_role;

-- down (reversible):
--   drop table if exists public.user_onboarding;
