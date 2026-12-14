-- supabase/seed.sql
-- ---------------------------------------------------------------------------
-- Loaded by `supabase db reset` (see supabase/config.toml [db.seed]).
--
-- WHY THIS FILE IS (ALMOST) EMPTY
--   Loginable QA users CANNOT be created from SQL. Better Auth stores users in
--   the `better_auth` schema and hashes passwords with scrypt inside the
--   application (see src/lib/auth.ts -> emailAndPassword.password.hash). A
--   plain SQL INSERT can therefore write a `better_auth."user"` row that can
--   never sign in. It would also miss the matching `better_auth."account"`
--   credential row.
--
--   Reproducible QA users + their workspace + sample invoices are created
--   instead by:
--
--       node scripts/seed-qa.mjs
--
--   That script signs up through POST /api/auth/sign-up/email (so the scrypt
--   hash is produced by the app), flips `emailVerified`, signs in, and seeds a
--   workspace + client + a draft and an issued invoice with real hashes.
--   See the header of scripts/seed-qa.mjs for usage and env vars.
--
-- WHAT THIS FILE DOES
--   Nothing that touches data. Reference data (jurisdictions, tax rule sets,
--   enums) is created idempotently by the migrations under supabase/migrations,
--   so re-seeding it here would only duplicate/conflict. This statement exists
--   so the file is valid SQL and `supabase db reset` reports that seeding ran.
--
--   If you later add genuinely non-auth, idempotent reference rows, add them
--   below. Prefer `insert ... on conflict do nothing` so repeated resets are
--   safe.
-- ---------------------------------------------------------------------------

do $$
begin
  raise notice 'supabase/seed.sql: no-op (loginable QA users are created by scripts/seed-qa.mjs)';
end
$$;
