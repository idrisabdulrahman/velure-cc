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
-- Reversible: the down section backfills a token for every token-less row
-- before restoring NOT NULL (the backfill is what makes the down safe on live
-- data). Run it only as a deliberate rollback.

alter table public.invoices alter column token drop not null;

-- down (reversible): backfill then restore the NOT NULL contract.
-- update public.invoices
--   set token = 'pub-' || gen_random_uuid()::text
--   where token is null;
-- alter table public.invoices alter column token set not null;
