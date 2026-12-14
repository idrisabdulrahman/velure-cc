# How the background scheduler is triggered

Status: **live and verified** (checked against the running project on 2026-12-13).

`src/server/scheduler.ts` (`runSchedulerTick`) — which runs `trial_lifecycle_emails`
plus `scheduled_invoice_emails`, `einvoice_submissions`, `recurring_generation`,
`billing_renewal_reminders` and `reminder_sweep` — is **not** driven by a Cloudflare
Cron Trigger and has no `scheduled()` handler. There is no `triggers.crons` block in
`wrangler.jsonc`, and none is needed.

The trigger is a **Supabase `pg_cron` + `pg_net` job that POSTs to a secret HTTP
endpoint on the app**. The endpoint is the whole entry point.

## Mechanism

```
pg_cron job "invoicly-scheduler-tick"  (*/10 * * * *, active)
        │  every 10 minutes, inside the database
        ▼
select public.invoke_scheduler_tick()          -- SECURITY DEFINER
        │  reads vault.decrypted_secrets:
        │    invoicly_scheduler_url     -> https://invoicly.cv/api/cron/tick
        │    invoicly_scheduler_secret  -> == INVOICE_SCHEDULER_SECRET
        ▼
net.http_post(url, Authorization: Bearer <secret>, body {})   -- pg_net, 10 s timeout
        │
        ▼
POST /api/cron/tick   (src/routes/api/cron/tick.ts -> handleCronTick)
        │  fails closed with 401 unless Authorization == "Bearer " + INVOICE_SCHEDULER_SECRET
        ▼
runSchedulerTick()  -> runs every job once, writes one `job_runs` row per job
```

- **Entrypoint:** `POST /api/cron/tick` (TanStack Start server route, `src/routes/api/cron/tick.ts`).
- **Auth:** shared bearer secret `INVOICE_SCHEDULER_SECRET` (min 32 chars, `src/env.ts`).
  Missing secret or wrong header → **401**. No user session, no tenant id.
- **Response:** `200` when every job succeeded, `500` when any job failed (body always
  lists every job; a retry is safe because each job is idempotent).
- **Cadence:** every **10 minutes** (`*/10 * * * *`). Chosen so scheduled sends and the
  short payment grace window are covered while each tick stays a small transaction.
- **Migrations that build this:**
  - `supabase/migrations/20261029000000_scheduler_pg_cron.sql` — enables `pg_cron` +
    `pg_net`, creates `public.invoke_scheduler_tick()`, schedules the job, adds the
    `reminder_events` unique partial index. Guarded: if either extension is missing it
    only raises a `NOTICE` and leaves the endpoint externally callable.
  - `supabase/migrations/20261122000001_rename_scheduler_vault_keys.sql` — repoints the
    function at the `invoicly_*` Vault keys and renames the job to
    `invoicly-scheduler-tick`.
  - `supabase/migrations/20261125000002_cleanup_legacy_velure_identifiers.sql` — drops
    the legacy `velure_*` Vault keys.

## Why there is no `triggers.crons`

The application is deployed as a Cloudflare Worker but the scheduler deliberately does
**not** use Cloudflare Cron Triggers: the tick needs service-role database access and a
single cross-job transaction/idempotency story, and the team chose Supabase as the
scheduler host (decision Q-E, 2026-10-29, `docs/DECISIONS.md`). The route is a plain
authenticated HTTP endpoint driven by the database. **Do not add `triggers.crons` to
`wrangler.jsonc`** — it would create a second, unauthenticated path into the same
`runSchedulerTick` and is not what production uses.

The two older per-job routes are **superseded** by the single tick and are no longer
wired to any scheduler:

- `POST /api/invoice/scheduled` (`src/routes/api/invoice/scheduled.ts`) — scheduled
  invoice emails only.
- `POST /api/invoice/submissions/scheduled` (`src/routes/api/invoice/submissions/scheduled.ts`)
  — e-invoice submission dispatch only (404 unless e-invoicing is enabled).

Both use the same `INVOICE_SCHEDULER_SECRET` bearer. They exist as manual tools; the
tick calls the same underlying functions. (There is also
`POST /api/payments/paystack/reconcile`, same secret, also reached from the tick job;
see `src/routes/api/payments/paystack/EGM.md`.)

## What an operator must configure

The trigger needs three things in place: the app route deployed and reachable, the
shared secret on both sides, and the Vault URL/secret plus the cron job in the database.

### 1. App (Cloudflare Worker `invoicly`)

Set these as Worker secrets/vars (already present in the live account):

| Name | Value | Notes |
| --- | --- | --- |
| `INVOICE_SCHEDULER_SECRET` | ≥ 32-char random string (`openssl rand -hex 32`) | Must equal the Vault `invoicly_scheduler_secret`. The route 401s without it. |
| `RESEND_API_KEY` | Resend API key | Required for trial/reminder emails to actually send. |
| `RESEND_FROM_EMAIL` | e.g. `Invoicly <no-reply@invoicly.cv>` | Domain must be **verified** in Resend. |
| `SITE_URL` | `https://invoicly.cv` | Used for links inside the trial emails. |
| `SCHEDULER_REMINDER_SEND_ENABLED` | `true`/`false` | Gates **only** the reminder sweep's outbound customer email. It does **not** gate trial-lifecycle emails. |

```bash
npx wrangler secret put INVOICE_SCHEDULER_SECRET
# deploy so the /api/cron/tick route exists in the running build:
pnpm deploy:worker      # or pnpm deploy:pages for the Pages target
```

### 2. Supabase (project `kbexydkmmfabfutgkbxn`)

Apply the scheduler migrations (the first also creates the `reminder_events` index):

```sql
-- 20261029000000_scheduler_pg_cron.sql  then  20261122000001_rename_scheduler_vault_keys.sql
```

Create the two Vault secrets. The URL must be the **public app URL** of the
deployment that serves the route, and the secret must be byte-for-byte equal to the
Worker's `INVOICE_SCHEDULER_SECRET`:

```sql
select vault.create_secret('https://invoicly.cv/api/cron/tick', 'invoicly_scheduler_url');
select vault.create_secret('<the same value as INVOICE_SCHEDULER_SECRET>', 'invoicly_scheduler_secret');
```

Ensure the cron job exists (the migration creates it; re-run after creating the Vault
secrets if the migration ran before them — the job no-ops with a `NOTICE` while the
secrets are absent):

```sql
select cron.schedule(
  'invoicly-scheduler-tick',
  '*/10 * * * *',
  'select public.invoke_scheduler_tick()'
);
```

If either extension is unavailable on the platform, enable them from the dashboard
(`pg_cron` via Integrations → Cron, `pg_net` via Database → Extensions) and re-run the
schedule block. If they truly cannot be enabled, the endpoint must be pinged by an
external scheduler instead — `POST https://invoicly.cv/api/cron/tick` with the bearer
header, at least every 10 minutes.

### 3. Verify

```sql
-- job is scheduled and active
select jobname, schedule, active, command from cron.job where jobname = 'invoicly-scheduler-tick';

-- fire one tick by hand, then read the result
select public.invoke_scheduler_tick();

-- last HTTP responses pg_net saw (status_code + body)
select id, status_code, timed_out, content, created
  from net._http_response order by id desc limit 5;

-- per-job bookkeeping written by the tick
select job_name, status, started_at, duration_ms, error
  from public.job_runs order by started_at desc limit 12;
```

A healthy tick answers `200` with a body listing all six jobs, and `job_runs` gains one
row per job. Manual end-to-end check of the endpoint itself:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' -X POST https://invoicly.cv/api/cron/tick \
  -H "Authorization: Bearer $INVOICE_SCHEDULER_SECRET"   # 200; 401 without the header
```

## Live state (verified 2026-12-13)

- `cron.job` → `invoicly-scheduler-tick`, `*/10 * * * *`, **active**.
- Vault → `invoicly_scheduler_url = https://invoicly.cv/api/cron/tick`,
  `invoicly_scheduler_secret` present (64 hex chars).
- Worker secrets → `INVOICE_SCHEDULER_SECRET`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`,
  `SITE_URL`, `SCHEDULER_REMINDER_SEND_ENABLED` all present.
- `net._http_response` → ticks every 10 min, `status_code = 200`, `timed_out = false`.
- `job_runs` → all six jobs `success` each tick, including
  `trial_lifecycle_emails` (~200 ms).

### Known caveat — the trial email is triggered, but one seed recipient is non-deliverable

Every live tick reports
`trial_lifecycle_emails ... warnings: { scanned: 1, sent: 0, skipped: 0, failed: 1 }`.
The scheduler is firing correctly. The cause is **data, not configuration**: the only
row inside the warning window is a seed/test owner whose account email is a reserved
`…@example.com` address (owner id `hv72ZxNdxJbO5yLac8pK7KmNeDDLSKL1`,
`trial_ends_at` 2026-12-15). Resend rejects the undeliverable recipient before an
email is created, so `markSent` never runs, the row stays due, and the send is retried
on every tick.

`list_due_trial_warnings(days => 3, limit => 5)` currently returns exactly that one row. If
Resend *does* create the message and then fails delivery, the reason appears only in the
Worker log (never in the database):

```
Email delivery failed: trial-warning {"statusCode":..., "name":..., "message":...}
```

Read it with `npx wrangler tail invoicly` (or the Cloudflare dashboard) during a tick.
The `invoicly.cv` sending domain is verified in Resend, so a real owner would deliver.
This is a mail-delivery issue, independent of the trigger; no scheduler setup is
missing.
