#!/usr/bin/env node
/**
 * scripts/seed-qa.mjs — reproducible QA seed for Invoicly.
 *
 * Creates a loginable QA user (Better Auth, scrypt-hashed by the app), a
 * workspace with the owner membership + active-workspace rows the app's
 * `ensureWorkspaceForUser` would create, one client, and two invoices that
 * clone an existing invoice's shape: a DRAFT and an ISSUED (unpaid) one.
 *
 * Why a script and not supabase/seed.sql:
 *   Better Auth stores users in the `better_auth` schema and scrypt-hashes
 *   passwords inside the application, so SQL cannot create a user that can
 *   actually sign in. This script signs up through the running app so the
 *   hash is real, then flips `emailVerified` and signs in to prove it works.
 *
 * USAGE
 *   # against local dev (defaults: APP_URL=http://localhost:3000,
 *   # DATABASE_URL read from ./.env, qa.seed@invoicly.cv / a dev password)
 *   node scripts/seed-qa.mjs
 *
 *   # against any target
 *   APP_URL=https://staging.example.com \
 *   DATABASE_URL="postgresql://...:5432/postgres" \
 *   SEED_EMAIL=qa.seed@invoicly.cv \
 *   SEED_PASSWORD='a-12+-char-password' \
 *   node scripts/seed-qa.mjs
 *
 *   # dry run: does every DB write inside one transaction and ROLLS BACK
 *   SEED_DRY_RUN=1 SEED_EMAIL=<an existing verified user> node scripts/seed-qa.mjs
 *
 * ENV
 *   APP_URL        Base URL of the running app (default: SITE_URL, else
 *                  http://localhost:3000).
 *   DATABASE_URL   Postgres connection string (default: ./.env DATABASE_URL).
 *                  The pooler port (:6543) is fine — writes run in a single
 *                  transaction.
 *   SEED_EMAIL     QA account email (default: qa.seed@invoicly.cv).
 *   SEED_PASSWORD  QA account password, >= 12 chars (dev default provided;
 *                  ALWAYS override outside local dev).
 *   SEED_NAME      Display name (default: "Invoicly QA").
 *   SEED_WORKSPACE_NAME  Workspace name used only when creating one.
 *   SEED_CLIENT_EMAIL / SEED_CLIENT_NAME  The buyer the two invoices bill.
 *   SEED_DRAFT_NUMBER / SEED_ISSUED_NUMBER  Invoice numbers (also the
 *                  idempotency keys for cleanup).
 *   SEED_DRY_RUN   "1"/"true" to roll everything back and skip HTTP calls.
 *
 * IDEMPOTENT: re-running reuses the same user/workspace and replaces only the
 * two seed invoices (matched by their invoice numbers) and the seed client
 * (matched by SEED_CLIENT_EMAIL). Nothing else in the workspace is touched.
 *
 * NOTES
 *   * cleanup DELETEs run under `set session_replication_role = replica`
 *     because issued invoices are delete-guarded (C3, migration 20261020000001)
 *     — the guard trigger does not fire in replica mode.
 *   * `fiscalization` is forced to {"status":"not_configured"} because the
 *     insert/update write-guard rejects any other value written by a
 *     non-service role (migration 20261027000000).
 *   * SEED_DRY_RUN=1 does not create/modify the auth user: point SEED_EMAIL at
 *     an existing account and no HTTP calls are made.
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..");
const require = createRequire(join(REPO_ROOT, "package.json"));
const { Client } = require("pg");

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/** Minimal .env reader (no dotenv dependency). */
function readEnvFile(path) {
	try {
		const out = {};
		for (const rawLine of readFileSync(path, "utf8").split("\n")) {
			const line = rawLine.trim();
			if (!line || line.startsWith("#")) continue;
			const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
			if (!match) continue;
			let value = match[2].trim();
			if (
				(value.startsWith('"') && value.endsWith('"')) ||
				(value.startsWith("'") && value.endsWith("'"))
			) {
				value = value.slice(1, -1);
			}
			out[match[1]] = value;
		}
		return out;
	} catch {
		return {};
	}
}

const dotenv = readEnvFile(join(REPO_ROOT, ".env"));
const pick = (...values) =>
	values.find((v) => v !== undefined && v !== null && v !== "");

const APP_URL = pick(
	process.env.APP_URL,
	process.env.SITE_URL,
	"http://localhost:3000",
).replace(/\/+$/, "");
const DATABASE_URL = pick(process.env.DATABASE_URL, dotenv.DATABASE_URL);
const SEED_EMAIL = pick(process.env.SEED_EMAIL, "qa.seed@invoicly.cv");
const SEED_PASSWORD = pick(
	process.env.SEED_PASSWORD,
	"invoicly-qa-seed-password",
);
const SEED_NAME = pick(process.env.SEED_NAME, "Invoicly QA");
const SEED_WORKSPACE_NAME = pick(
	process.env.SEED_WORKSPACE_NAME,
	"QA Workspace",
);
const SEED_CLIENT_EMAIL = pick(
	process.env.SEED_CLIENT_EMAIL,
	"qa.buyer@invoicly.cv",
);
const SEED_CLIENT_NAME = pick(process.env.SEED_CLIENT_NAME, "QA Buyer Co");
const SEED_DRAFT_NUMBER = pick(process.env.SEED_DRAFT_NUMBER, "INV-SEED-0001");
const SEED_ISSUED_NUMBER = pick(process.env.SEED_ISSUED_NUMBER, "INV-SEED-0002");
const DRY_RUN = ["1", "true", "yes"].includes(
	String(process.env.SEED_DRY_RUN ?? "").toLowerCase(),
);

if (!DATABASE_URL) {
	throw new Error(
		"DATABASE_URL is not set and ./.env has no DATABASE_URL. Pass DATABASE_URL=<connection string>.",
	);
}
if (!DRY_RUN && SEED_PASSWORD.length < 12) {
	throw new Error(
		`SEED_PASSWORD must be at least 12 characters (Better Auth minimum); got ${SEED_PASSWORD.length}.`,
	);
}

// jsonb columns that node-postgres would otherwise mis-serialize (a JS array
// becomes a Postgres array literal, not JSON). Anything else passes through.
const JSONB_COLUMNS = new Set([
	// invoices
	"notes",
	"line_items",
	"template_settings",
	"top_block",
	"bottom_block",
	"compliance",
	"fiscalization",
	"reminder",
	"sync",
	"lifecycle",
	"shipment_details",
	// clients
	"contact",
	"buyer_profile_issues",
]);

const encode = (column, value) =>
	JSONB_COLUMNS.has(column) && value !== null && value !== undefined
		? JSON.stringify(value)
		: value;

const quoteIdent = (name) => `"${name.replace(/"/g, '""')}"`;

async function insertRow(client, table, row, returning = "id") {
	const columns = Object.keys(row);
	const sql = `insert into ${table} (${columns
		.map(quoteIdent)
		.join(", ")}) values (${columns.map((_, i) => `$${i + 1}`).join(", ")})
		returning ${returning}`;
	const result = await client.query(
		sql,
		columns.map((column) => encode(column, row[column])),
	);
	return result.rows[0];
}

const isoDate = (date) => date.toISOString().slice(0, 10);
const newToken = () => randomBytes(16).toString("hex");

// ---------------------------------------------------------------------------
// HTTP: sign up + sign in through the running app (real scrypt hash)
// ---------------------------------------------------------------------------

async function postJson(path, body) {
	const response = await fetch(`${APP_URL}${path}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
		redirect: "manual",
	});
	const text = await response.text();
	let json;
	try {
		json = JSON.parse(text);
	} catch {
		json = null;
	}
	return { status: response.status, text, json };
}

async function signUp() {
	const result = await postJson("/api/auth/sign-up/email", {
		email: SEED_EMAIL,
		password: SEED_PASSWORD,
		name: SEED_NAME,
	});
	if (result.status >= 200 && result.status < 300) {
		// requireEmailVerification=true -> no session token, but user.id is set.
		console.log(`  sign-up: ${result.status} (created ${SEED_EMAIL})`);
		return;
	}
	if (/already exists/i.test(result.text)) {
		console.log(`  sign-up: ${result.status} (user already exists, reusing)`);
		return;
	}
	throw new Error(
		`sign-up failed: HTTP ${result.status} ${result.text.slice(0, 300)}`,
	);
}

async function signIn() {
	const result = await postJson("/api/auth/sign-in/email", {
		email: SEED_EMAIL,
		password: SEED_PASSWORD,
	});
	if (result.status === 200) {
		console.log("  sign-in: 200 (QA user is loginable)");
		return;
	}
	if (/not verified/i.test(result.text)) {
		throw new Error(
			`sign-in refused: email still unverified for ${SEED_EMAIL}. The emailVerified flip did not take effect.`,
		);
	}
	if (/invalid|password/i.test(result.text)) {
		throw new Error(
			`sign-in refused (password mismatch) for ${SEED_EMAIL}. Move the account aside or pick another SEED_EMAIL. HTTP ${result.status}: ${result.text.slice(0, 200)}`,
		);
	}
	throw new Error(
		`sign-in failed: HTTP ${result.status} ${result.text.slice(0, 300)}`,
	);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
	const isLocal = /(^|@)(localhost|127\.0\.0\.1|\[::1\])/.test(
		new URL(DATABASE_URL).host,
	);
	const client = new Client({
		connectionString: DATABASE_URL,
		ssl: isLocal ? false : { rejectUnauthorized: false },
	});

	console.log(`seed-qa${DRY_RUN ? " [DRY RUN]" : ""}`);
	console.log(`  app:  ${APP_URL}`);
	console.log(`  user: ${SEED_EMAIL}`);

	await client.connect();
	try {
		// 1. Ensure the auth user exists (skipped in dry-run, which never
		//    mutates the auth tables).
		if (!DRY_RUN) {
			await signUp();
			// 2. Verify the email out-of-band: SQL cannot create the user, but
			//    it can clear the requireEmailVerification gate. Committed on its
			//    own so the app's own connection sees it during sign-in.
			const verified = await client.query(
				`update better_auth."user"
				    set "emailVerified" = true, "updatedAt" = now()
				  where email = $1 and "emailVerified" is not true
				  returning id`,
				[SEED_EMAIL],
			);
			if (verified.rowCount > 0) console.log("  emailVerified: set true");
			// 3. Prove the credentials work through the real endpoint.
			await signIn();
		}

		const userRow = (
			await client.query(
				`select id from better_auth."user" where email = $1 limit 1`,
				[SEED_EMAIL],
			)
		).rows[0];
		if (!userRow) {
			throw new Error(
				`No better_auth."user" row for ${SEED_EMAIL}. ${DRY_RUN ? "Dry-run needs an existing user." : "Sign-up did not create one."}`,
			);
		}
		const userId = userRow.id;

		await client.query("begin");

		if (DRY_RUN) {
			await client.query(
				`update better_auth."user" set "emailVerified" = true, "updatedAt" = now() where id = $1`,
				[userId],
			);
		}

		// 4. Resolve the workspace exactly like ensureWorkspaceForUser:
		//    active -> owned -> create. Data lands in a workspace the app will
		//    actually open for this user.
		let workspaceId = (
			await client.query(
				`select workspace_id from public.active_workspaces where user_id = $1 limit 1`,
				[userId],
			)
		).rows[0]?.workspace_id;

		if (!workspaceId) {
			workspaceId = (
				await client.query(
					`select id from public.workspaces where owner_id = $1 order by created_at asc nulls last, id asc limit 1`,
					[userId],
				)
			).rows[0]?.id;
		}

		if (!workspaceId) {
			workspaceId = (
				await insertRow(client, "public.workspaces", {
					owner_id: userId,
					name: SEED_WORKSPACE_NAME,
					legal_name: SEED_WORKSPACE_NAME,
					email: "",
					phone: "",
					address: "",
					website: "",
					tax_id: "",
					rc_number: "",
					country_code: "NG",
					base_currency: "NGN",
					seller_tax_status: "vat_registered",
					tax_rule_set_version: "ng-2026-q1",
					reminders_enabled: true,
					reminder_signature: "Invoicly Finance Team",
					invoice_number_mode: "prefix",
					invoice_number_prefix: "INV",
					next_invoice_sequence: 1,
					default_payment_terms_days: 14,
				})
			).id;
			console.log(`  workspace: created ${workspaceId}`);
		} else {
			console.log(`  workspace: reusing ${workspaceId}`);
		}

		// Mirror ensureWorkspaceForUser's membership + active rows (idempotent).
		await client.query(
			`insert into public.workspace_members (workspace_id, user_id, role)
			 values ($1, $2, 'owner')
			 on conflict (workspace_id, user_id) do nothing`,
			[workspaceId, userId],
		);
		await client.query(
			`insert into public.active_workspaces (user_id, workspace_id)
			 values ($1, $2)
			 on conflict (user_id) do update set workspace_id = excluded.workspace_id, updated_at = now()`,
			[userId, workspaceId],
		);

		// 5. Clean prior seed rows. Issued invoices are delete-guarded (C3), so
		//    lift triggers for these DELETEs only.
		await client.query("set session_replication_role = replica");
		const deletedInvoices = await client.query(
			`delete from public.invoices where workspace_id = $1 and invoice_number in ($2, $3)`,
			[workspaceId, SEED_DRAFT_NUMBER, SEED_ISSUED_NUMBER],
		);
		const deletedClients = await client.query(
			`delete from public.clients where workspace_id = $1 and email = $2`,
			[workspaceId, SEED_CLIENT_EMAIL],
		);
		await client.query("set session_replication_role = origin");
		console.log(
			`  cleanup: removed ${deletedInvoices.rowCount} invoice(s), ${deletedClients.rowCount} client(s)`,
		);

		// 6. New client — clone a real client's shape when one exists.
		const now = new Date();
		const srcClient = (
			await client.query(
				`select c.* from public.clients c where c.workspace_id is not null order by c.created_at asc nulls last, c.id asc limit 1`,
			)
		).rows[0];
		const clientShape = srcClient ? { ...srcClient } : null;
		if (clientShape) delete clientShape.id;

		const clientRow = clientShape
			? await insertRow(client, "public.clients", {
					...clientShape,
					workspace_id: workspaceId,
					owner_id: userId,
					name: SEED_CLIENT_NAME,
					company: SEED_CLIENT_NAME,
					email: SEED_CLIENT_EMAIL,
					phone: null,
					created_at: now,
					updated_at: now,
				})
			: await insertRow(client, "public.clients", {
					workspace_id: workspaceId,
					owner_id: userId,
					name: SEED_CLIENT_NAME,
					company: SEED_CLIENT_NAME,
					email: SEED_CLIENT_EMAIL,
					phone: null,
					website: null,
					billing_address: null,
					tax_id: null,
					currency: "NGN",
					payment_terms: "Net 14",
					internal_notes: null,
					contact: {},
					favorite: false,
					status: "active",
					created_at: now,
					updated_at: now,
				});
		console.log(`  client: ${clientRow.id}`);

		// 7. Source invoice to clone (any workspace), captured before inserts.
		const srcInvoice = (
			await client.query(
				`select i.* from public.invoices i order by (i.status = 'draft') desc, i.created_at asc nulls last, i.id asc limit 1`,
			)
		).rows[0];

		// Fields that must NOT carry over from the source row.
		const common = {
			workspace_id: workspaceId,
			user_id: userId,
			customer_id: clientRow.id,
			customer_name: SEED_CLIENT_NAME,
			document_type: "standard",
			issue_date: isoDate(now),
			due_date: isoDate(new Date(now.getTime() + 14 * 864e5)),
			payment_amount: 0,
			payment_provider: null,
			payment_link: null,
			paid_at: null,
			payment_reference: null,
			canceled_at: null,
			deleted_at: null,
			finalized_at: null,
			scheduled_at: null,
			schedule_version: null,
			token_revoked_at: null,
			fiscalization: { status: "not_configured" },
			corrects_invoice_id: null,
			corrected_at: null,
			current_version: 1,
			quote_status: null,
			quote_sent_at: null,
			quote_accepted_at: null,
			quote_converted_invoice_id: null,
			created_at: now,
			updated_at: now,
		};

		const shape = srcInvoice
			? { ...srcInvoice }
			: {
					currency: "NGN",
					line_items: [],
					invoice_type: "one-time",
					invoice_size: "A4",
					date_format: "ng",
				};
		delete shape.id;

		const draftRow = await insertRow(
			client,
			"public.invoices",
			{
				...shape,
				...common,
				token: newToken(),
				invoice_number: SEED_DRAFT_NUMBER,
				status: "draft",
				delivered_at: null,
				lifecycle: {},
			},
			"id, invoice_number, status",
		);

		const sentAt = new Date().toISOString();
		const issuedRow = await insertRow(
			client,
			"public.invoices",
			{
				...shape,
				...common,
				token: newToken(),
				invoice_number: SEED_ISSUED_NUMBER,
				status: "unpaid",
				delivered_at: now,
				lifecycle: { sentAt, emailDeliveredAt: sentAt },
			},
			"id, invoice_number, status",
		);

		if (DRY_RUN) {
			await client.query("rollback");
			console.log("  draft:  (rolled back)", draftRow);
			console.log("  issued: (rolled back)", issuedRow);
			console.log("DRY RUN complete — no data committed.");
		} else {
			await client.query("commit");
			console.log("  draft: ", draftRow);
			console.log("  issued:", issuedRow);
			console.log(
				`Seeded workspace ${workspaceId} for ${SEED_EMAIL}. Sign in at ${APP_URL}/auth`,
			);
		}
	} catch (error) {
		await client.query("rollback").catch(() => {});
		await client.query("set session_replication_role = origin").catch(() => {});
		throw error;
	} finally {
		await client.end().catch(() => {});
	}
}

main().catch((error) => {
	console.error(`seed-qa failed: ${error.message}`);
	process.exitCode = 1;
});
