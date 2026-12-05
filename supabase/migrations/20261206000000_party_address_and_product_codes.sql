-- G1: jurisdiction-neutral party address and product identification.
--
-- A UBL e-invoice (the NRS/MBS format, and Peppol/EN 16931 generally) carries a
-- STRUCTURED postal address on each party and codes on each line item. Those
-- are international fields, not Nigeria-only, so they are added to the neutral
-- core as OPTIONAL columns on the existing tables. A provider adapter
-- (NRS/Peppol) maps core -> UBL later; nothing here calls a provider, changes
-- money or adds RLS.
--
-- Columns: parties (clients, workspaces) get street_name, city_name, region,
-- sub_region (an optional sub-national level such as an LGA), postal_zone and
-- country_code (workspaces already has country_code; clients gains one).
-- products gets code (the seller's item id / SKU -> sellers_item_identification),
-- hsn_code (Harmonized System classification) and category
-- (-> product_category); unit_name stays the unit of measure (-> price_unit).
--
-- Every column is NULLABLE with no default: an existing row keeps NULL and a
-- client/product/workspace still saves without any of them. No existing column
-- is added to, rewritten or dropped: `clients.billing_address` and
-- `workspaces.address` stay byte-for-byte as the user left them, and the
-- printable free text address is never parsed into parts.

alter table public.clients
  add column street_name text check (
    street_name is null or char_length(street_name) <= 300
  ),
  add column city_name text check (
    city_name is null or char_length(city_name) <= 200
  ),
  add column region text check (
    region is null or char_length(region) <= 200
  ),
  add column sub_region text check (
    sub_region is null or char_length(sub_region) <= 200
  ),
  add column postal_zone text check (
    postal_zone is null or char_length(postal_zone) <= 32
  ),
  add column country_code text check (
    country_code is null or country_code ~ '^[A-Z]{2,3}$'
  );

alter table public.workspaces
  add column street_name text check (
    street_name is null or char_length(street_name) <= 300
  ),
  add column city_name text check (
    city_name is null or char_length(city_name) <= 200
  ),
  add column region text check (
    region is null or char_length(region) <= 200
  ),
  add column sub_region text check (
    sub_region is null or char_length(sub_region) <= 200
  ),
  add column postal_zone text check (
    postal_zone is null or char_length(postal_zone) <= 32
  );

alter table public.products
  add column code text check (
    code is null or (btrim(code) <> '' and char_length(code) <= 100)
  ),
  add column hsn_code text check (
    hsn_code is null or (btrim(hsn_code) <> '' and char_length(hsn_code) <= 32)
  ),
  add column category text check (
    category is null or (btrim(category) <> '' and char_length(category) <= 200)
  );

-- Conservative backfill. The workspace supplier profile already stores a
-- dedicated structured `address_state` (migration
-- 20261016000001_supplier_profile_validation_flags.sql), which is a confident
-- mapping onto the generic `region`. Nothing else is backfilled:
-- `workspaces.address` and `clients.billing_address` are free text and are
-- NEVER parsed into street/city parts, and there is no confident seller
-- city/postal source. `region is null` makes the update selective and safely
-- re-runnable, and it writes only the new column.
update public.workspaces
set region = btrim(address_state)
where region is null
  and address_state is not null
  and btrim(address_state) <> '';

-- Reversal (run manually if this migration must be undone; schema only — the
-- backfill copied the existing `address_state` into `region` and wrote nothing
-- outside the new columns, so no user data needs restoring):
--
-- alter table public.clients
--   drop column street_name,
--   drop column city_name,
--   drop column region,
--   drop column sub_region,
--   drop column postal_zone,
--   drop column country_code;
-- alter table public.workspaces
--   drop column street_name,
--   drop column city_name,
--   drop column region,
--   drop column sub_region,
--   drop column postal_zone;
-- alter table public.products
--   drop column code,
--   drop column hsn_code,
--   drop column category;
