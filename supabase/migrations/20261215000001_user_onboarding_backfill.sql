-- Existing accounts predate the onboarding surfaces.
--
-- `20261215000000_user_onboarding` moved the tour/checklist state server-side,
-- but a user who signed up before it has no row, so the client would treat them
-- as brand new and show the tour once more. Mark every CURRENT user as having
-- seen the tour and dismissed the checklist, so upgrading never re-prompts an
-- account that has existed for a while. Only accounts created after this
-- migration get the first-run tour.

insert into public.user_onboarding (
  user_id,
  tour_seen_at,
  checklist_dismissed_at
)
select
  u.id,
  now(),
  now()
from better_auth."user" u
on conflict (user_id) do nothing;

-- down (reversible): the rows are indistinguishable from a user who genuinely
-- saw the tour, so there is no safe targeted rollback. To re-enable onboarding
-- for everyone, `truncate public.user_onboarding;`.