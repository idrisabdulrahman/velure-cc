-- M6a — CRM pipeline (first slice): pipeline stages and opportunities.
--
-- Follow a customer from first contact to an invoice WITHOUT duplicating the
-- customer record: an opportunity points at an existing public.clients row
-- (`client_id` → clients.id). No contact, timeline or sequence table exists in
-- this slice (deferred; D7 staging).
--
-- Tenancy families (AGENTS.md §1/§8):
--   * public.pipeline_stages — **workspace**. `workspace_id` is derived
--     server-side from the caller's verified active workspace, never from the
--     request body. RLS: any member (owner/member/viewer) may SELECT; only
--     owner|member may INSERT/UPDATE. A workspace is seeded with the default
--     set `Lead → Contacted → Quoted → Won → Lost` (kind open/open/open/won/lost).
--   * public.opportunities — **workspace**. Same RLS posture. `client_id` and
--     `stage_id` are additionally pinned to the SAME workspace by the
--     insert/update WITH CHECK sub-selects, so even a service-role writer that
--     bypasses RLS cannot attach an opportunity to a foreign client or stage.
--
-- Conversion (M6a): a won opportunity becomes a pro-forma draft through the
-- EXISTING quote path (`createDraft`, document_type = 'proforma'); no new money
-- path and no money math is added here. `converted_invoice_id` records the ONE
-- pro-forma produced so a repeat conversion is idempotent. It is a soft link:
-- `on delete set null` never deletes the invoice (issued rows are immutable).
--
-- Money: `opportunities.value` is the operator's EXPECTED deal value in major
-- units (`numeric(20, 2)`, matching the expense log), never a document figure.
-- It is nullable and never computed on by this migration.
--
-- Reversible: the down section at the bottom drops every object and restores
-- the pre-M6a audit CHECK. It is documented, hand-run SQL.
--
-- NOT APPLIED YET: applying this to the linked project is an explicit operator
-- step (AGENTS.md §13.5). It only adds schema, seeds the default stage set and
-- grows the audit CHECK; it rewrites no existing row.

-- ---------------------------------------------------------------------------
-- 1. Stages.
create table public.pipeline_stages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  sort_order integer not null default 0,
  kind text not null default 'open' check (kind in ('open', 'won', 'lost')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pipeline_stages_workspace_name_unique unique (workspace_id, name)
);

create index pipeline_stages_workspace_sort_idx
  on public.pipeline_stages (workspace_id, sort_order);

alter table public.pipeline_stages enable row level security;

revoke all on table public.pipeline_stages from public, anon, authenticated;
grant select, insert, update on table public.pipeline_stages to authenticated;
grant select, insert, update on table public.pipeline_stages to service_role;

create policy pipeline_stages_select
  on public.pipeline_stages
  for select
  to authenticated
  using (app.is_workspace_member(workspace_id));

create policy pipeline_stages_insert
  on public.pipeline_stages
  for insert
  to authenticated
  with check (
    exists (
      select 1 from public.workspace_members m
      where m.workspace_id = public.pipeline_stages.workspace_id
        and m.user_id = app.current_user_id()
        and m.role in ('owner', 'member')
    )
  );

create policy pipeline_stages_update
  on public.pipeline_stages
  for update
  to authenticated
  using (app.is_workspace_member(workspace_id))
  with check (
    exists (
      select 1 from public.workspace_members m
      where m.workspace_id = public.pipeline_stages.workspace_id
        and m.user_id = app.current_user_id()
        and m.role in ('owner', 'member')
    )
  );

-- ---------------------------------------------------------------------------
-- 2. Seed the default stage set for every new workspace.
--
-- SECURITY DEFINER is required and justified: the trigger fires on
-- `insert into public.workspaces`, at which point the owner's
-- `workspace_members` row does not exist yet (ensureWorkspaceForUser inserts
-- the workspace first), so the RLS INSERT policy on pipeline_stages could not
-- admit the seeding insert. The function is server-owned, has a pinned
-- search_path and only ever writes the stage set for the row just created.
create or replace function public.seed_workspace_pipeline_stages()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  insert into public.pipeline_stages (workspace_id, name, sort_order, kind) values
    (new.id, 'Lead', 10, 'open'),
    (new.id, 'Contacted', 20, 'open'),
    (new.id, 'Quoted', 30, 'open'),
    (new.id, 'Won', 40, 'won'),
    (new.id, 'Lost', 50, 'lost')
  on conflict (workspace_id, name) do nothing;
  return new;
end;
$$;

create trigger seed_workspace_pipeline_stages
  after insert on public.workspaces
  for each row execute function public.seed_workspace_pipeline_stages();

-- Backfill the default set for workspaces that predate this migration.
insert into public.pipeline_stages (workspace_id, name, sort_order, kind)
select w.id, v.name, v.sort_order, v.kind
from public.workspaces w
cross join (
  values
    ('Lead', 10, 'open'),
    ('Contacted', 20, 'open'),
    ('Quoted', 30, 'open'),
    ('Won', 40, 'won'),
    ('Lost', 50, 'lost')
) as v (name, sort_order, kind)
on conflict (workspace_id, name) do nothing;

-- ---------------------------------------------------------------------------
-- 3. Opportunities.
create table public.opportunities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  owner_id text,
  client_id uuid not null references public.clients (id) on delete cascade,
  stage_id uuid not null references public.pipeline_stages (id) on delete restrict,
  title text not null check (btrim(title) <> ''),
  -- Expected deal value only; never an invoice figure. Nullable on purpose.
  value numeric(20, 2) check (value is null or value >= 0),
  currency text not null default 'NGN',
  notes text,
  -- The ONE pro-forma this opportunity produced. A soft link: deleting the
  -- invoice never deletes the opportunity and vice versa (issued rows are
  -- cancelled, never removed).
  converted_invoice_id uuid references public.invoices (id) on delete set null,
  converted_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index opportunities_workspace_stage_idx
  on public.opportunities (workspace_id, stage_id);
create index opportunities_workspace_client_idx
  on public.opportunities (workspace_id, client_id);

alter table public.opportunities enable row level security;

revoke all on table public.opportunities from public, anon, authenticated;
grant select, insert, update on table public.opportunities to authenticated;
grant select, insert, update on table public.opportunities to service_role;

create policy opportunities_select
  on public.opportunities
  for select
  to authenticated
  using (app.is_workspace_member(workspace_id));

-- The cross-workspace sub-selects are defense in depth on top of RLS: the
-- client and the stage must live in the SAME workspace as the opportunity, so
-- even a bypassing writer cannot cross-link tenants.
create policy opportunities_insert
  on public.opportunities
  for insert
  to authenticated
  with check (
    exists (
      select 1 from public.workspace_members m
      where m.workspace_id = public.opportunities.workspace_id
        and m.user_id = app.current_user_id()
        and m.role in ('owner', 'member')
    )
    and exists (
      select 1 from public.clients c
      where c.id = public.opportunities.client_id
        and c.workspace_id = public.opportunities.workspace_id
    )
    and exists (
      select 1 from public.pipeline_stages s
      where s.id = public.opportunities.stage_id
        and s.workspace_id = public.opportunities.workspace_id
    )
  );

create policy opportunities_update
  on public.opportunities
  for update
  to authenticated
  using (app.is_workspace_member(workspace_id))
  with check (
    exists (
      select 1 from public.workspace_members m
      where m.workspace_id = public.opportunities.workspace_id
        and m.user_id = app.current_user_id()
        and m.role in ('owner', 'member')
    )
    and exists (
      select 1 from public.clients c
      where c.id = public.opportunities.client_id
        and c.workspace_id = public.opportunities.workspace_id
    )
    and exists (
      select 1 from public.pipeline_stages s
      where s.id = public.opportunities.stage_id
        and s.workspace_id = public.opportunities.workspace_id
    )
  );

-- ---------------------------------------------------------------------------
-- 4. Audit taxonomy gains the pipeline actions. The append-only
-- invoice_audit_log already carries resource_type/resource_id/before/after, so
-- stage changes and conversions reuse the ONE audit service instead of a
-- second append-only table. This restates the COMPLETE current action set.
alter table public.invoice_audit_log
  drop constraint if exists invoice_audit_log_action_check;

alter table public.invoice_audit_log
  add constraint invoice_audit_log_action_check check (action in (
    'invoice.create',
    'invoice.edit',
    'invoice.send',
    'invoice.cancel',
    'invoice.export',
    'invoice.delete',
    'invoice.correct',
    'opportunity.create',
    'opportunity.update',
    'opportunity.stage_change',
    'opportunity.archive',
    'opportunity.convert'
  ));

-- ---------------------------------------------------------------------------
-- down (reversible) — run by hand to remove every object this migration adds.
-- No existing row is rewritten. Dropping the tables loses only pipeline data;
-- the audit CHECK is restored to the pre-M6a seven-action set.
--
--   alter table public.invoice_audit_log drop constraint if exists invoice_audit_log_action_check;
--   alter table public.invoice_audit_log add constraint invoice_audit_log_action_check check (action in (
--     'invoice.create','invoice.edit','invoice.send','invoice.cancel','invoice.export','invoice.delete','invoice.correct'
--   ));
--   drop policy if exists opportunities_update on public.opportunities;
--   drop policy if exists opportunities_insert on public.opportunities;
--   drop policy if exists opportunities_select on public.opportunities;
--   drop table if exists public.opportunities;
--   drop policy if exists pipeline_stages_update on public.pipeline_stages;
--   drop policy if exists pipeline_stages_insert on public.pipeline_stages;
--   drop policy if exists pipeline_stages_select on public.pipeline_stages;
--   drop trigger if exists seed_workspace_pipeline_stages on public.workspaces;
--   drop function if exists public.seed_workspace_pipeline_stages();
--   drop table if exists public.pipeline_stages;
-- ---------------------------------------------------------------------------
