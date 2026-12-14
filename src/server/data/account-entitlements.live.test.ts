import { importJWK, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * A10 live gate — the account write guard (`app.assert_account_can_write`) on
 * the REAL project, against REAL minted JWTs.
 *
 * Run with:
 *   A10_LIVE=1 SUPABASE_JWT_PRIVATE_JWK=... SUPABASE_SERVICE_ROLE_KEY=... \
 *     pnpm exec vitest run src/server/data/account-entitlements.live.test.ts
 *
 * Skipped (green, no-op) under plain `pnpm test`.
 *
 * `account-entitlements-migration.test.ts` only regex-matches the migration
 * text; it cannot catch a logic regression in the guard. This suite is the
 * behavioural half:
 *
 *   1. an expired owner's write is refused with PT403 / ACCOUNT_READ_ONLY;
 *   2. the guard resolves the WORKSPACE owner, so an expired owner cannot
 *      bypass it by sending a foreign (active) `owner_id` alongside their own
 *      `workspace_id` — the C1 regression;
 *   3. a member writing into an expired owner's workspace is refused even
 *      though the member owns nothing;
 *   4. UPDATE of an existing row is judged on the existing tenant, not the
 *      payload;
 *   5. a member cannot rewrite `workspaces.owner_id`;
 *   6. a live trial owner still writes normally (the guard does not overshoot);
 *   7. service_role (webhooks/cron/backfill) is never gated.
 *
 * Fixture ids deliberately avoid the `a10-`/`test-`/`ci-`/`e2e-` prefixes that
 * `app.is_internal_owner` treats as never-expiring; otherwise these accounts
 * could not be given an expired clock.
 */
const LIVE = process.env.A10_LIVE === "1";
const gate = LIVE ? describe : describe.skip;

const SUPABASE_URL =
	process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL ?? "";
const ANON_KEY =
	process.env.VITE_SUPABASE_PUBLISHABLE_KEY ??
	process.env.SUPABASE_PUBLISHABLE_KEY ??
	"";
const PRIVATE_JWK = process.env.SUPABASE_JWT_PRIVATE_JWK ?? "";
const SERVICE_KEY =
	process.env.SUPABASE_SERVICE_ROLE_KEY ??
	process.env.SUPABASE_SECRET_KEY ??
	"";

const suffix = `${Date.now()}`;
const EXPIRED = `entlive-expired-${suffix}`;
const TRIAL = `entlive-trial-${suffix}`;
const MEMBER = `entlive-member-${suffix}`;

let expiredToken = "";
let trialToken = "";
let memberToken = "";
let workspaceExpired = "";
let workspaceTrial = "";

async function mintFor(userId: string) {
	const jwk = JSON.parse(PRIVATE_JWK) as Record<string, unknown>;
	if (typeof jwk.kid !== "string") {
		throw new Error(
			"SUPABASE_JWT_PRIVATE_JWK must include its Supabase key kid",
		);
	}
	return new SignJWT({
		sub: userId,
		invoicly_user_id: userId,
		role: "authenticated",
		aud: "authenticated",
	})
		.setIssuedAt()
		.setExpirationTime(Math.floor(Date.now() / 1000) + 60 * 30)
		.setProtectedHeader({ alg: "ES256", kid: jwk.kid, typ: "JWT" })
		.sign(await importJWK({ ...jwk, key_ops: ["sign"] }, "ES256"));
}

/**
 * PostgREST exactly as the browser's supabase-js client calls it.
 *
 * The project's publishable and secret keys are opaque (`sb_…`), not JWTs, so
 * they belong in the `apikey` header only. `Authorization: Bearer` is reserved
 * for real minted user JWTs; an opaque key there makes PostgREST reject the
 * request with PGRST301 ("Expected 3 parts in JWT; got 1"). Service-role calls
 * authenticate as service_role via `apikey`, so they send no bearer.
 */
async function rest(
	method: string,
	path: string,
	options: { token?: string | null; body?: unknown; prefer?: string } = {},
) {
	const isService = options.token === SERVICE_KEY;
	const headers: Record<string, string> = {
		apikey: isService ? SERVICE_KEY : ANON_KEY,
		prefer: options.prefer ?? "return=representation",
	};
	if (options.token && !isService)
		headers.authorization = `Bearer ${options.token}`;
	if (options.body !== undefined) headers["content-type"] = "application/json";
	const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
		method,
		headers,
		body: options.body === undefined ? undefined : JSON.stringify(options.body),
	});
	const text = await res.text();
	let body: unknown = null;
	try {
		body = text ? JSON.parse(text) : null;
	} catch {
		/* non-JSON error body */
	}
	return { status: res.status, body, text: text.slice(0, 300) };
}

/** service_role bypasses RLS and the guard; used only for fixture setup. */
const admin = (method: string, path: string, body?: unknown) =>
	rest(method, path, { token: SERVICE_KEY, body });

const rows = (value: unknown) => (Array.isArray(value) ? value : []);

function scratchClient(overrides: Record<string, unknown>) {
	return {
		name: `Ent guard scratch ${Math.random().toString(36).slice(2, 8)}`,
		email: `entlive-${Math.random().toString(36).slice(2, 8)}@example.test`,
		currency: "NGN",
		payment_terms: "Net 7",
		contact: {},
		favorite: false,
		status: "active",
		...overrides,
	};
}

/** The guard raises PT403 with the ACCOUNT_READ_ONLY message. */
function expectReadOnly(result: Awaited<ReturnType<typeof rest>>) {
	expect(result.status, result.text).toBe(403);
	expect(JSON.stringify(result.body)).toContain("ACCOUNT_READ_ONLY");
}

async function createWorkspace(ownerId: string, token: string, name: string) {
	const created = await rest("POST", "workspaces?select=id", {
		token,
		body: {
			owner_id: ownerId,
			name,
			country_code: "NG",
			base_currency: "NGN",
			reminders_enabled: false,
		},
	});
	expect(created.status, created.text).toBe(201);
	return (rows(created.body)[0] as { id: string }).id;
}

/** The seed trigger writes a `trial` row; rewrite it to an expired clock. */
async function forceExpired(ownerId: string) {
	const past = new Date(Date.now() - 60_000).toISOString();
	const updated = await admin(
		"PATCH",
		`account_entitlements?owner_id=eq.${ownerId}`,
		{ status: "expired", trial_ends_at: past },
	);
	expect(updated.status, updated.text).toBe(200);
	expect(rows(updated.body).length, updated.text).toBe(1);
}

gate("account write guard (live)", () => {
	beforeAll(async () => {
		if (!SUPABASE_URL || !ANON_KEY || !PRIVATE_JWK || !SERVICE_KEY) {
			throw new Error(
				"A10_LIVE entitlement gate requires VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY, SUPABASE_JWT_PRIVATE_JWK and SUPABASE_SERVICE_ROLE_KEY",
			);
		}
		expiredToken = await mintFor(EXPIRED);
		trialToken = await mintFor(TRIAL);
		memberToken = await mintFor(MEMBER);

		workspaceExpired = await createWorkspace(
			EXPIRED,
			expiredToken,
			`Ent guard expired ${suffix}`,
		);
		workspaceTrial = await createWorkspace(
			TRIAL,
			trialToken,
			`Ent guard trial ${suffix}`,
		);
		// The seed trigger created a live trial row for each; expire one only.
		await forceExpired(EXPIRED);

		for (const [userId, workspaceId, role] of [
			[EXPIRED, workspaceExpired, "owner"],
			[TRIAL, workspaceTrial, "owner"],
			[MEMBER, workspaceExpired, "member"],
		] as const) {
			const membership = await admin("POST", "workspace_members", {
				workspace_id: workspaceId,
				user_id: userId,
				role,
			});
			expect(membership.status, membership.text).toBe(201);
		}
	});

	afterAll(async () => {
		for (const owner of [EXPIRED, TRIAL, MEMBER]) {
			await admin("DELETE", `account_entitlements?owner_id=eq.${owner}`);
		}
		for (const workspaceId of [workspaceExpired, workspaceTrial]) {
			if (!workspaceId) continue;
			await admin("DELETE", `clients?workspace_id=eq.${workspaceId}`);
			await admin("DELETE", `workspace_members?workspace_id=eq.${workspaceId}`);
			const removed = await admin("DELETE", `workspaces?id=eq.${workspaceId}`);
			if (rows(removed.body).length !== 1) {
				console.warn(
					`A10 entitlement guard: scratch workspace ${workspaceId} may remain (status ${removed.status})`,
				);
			}
		}
	});

	it("refuses an expired owner's write with PT403 / ACCOUNT_READ_ONLY", async () => {
		const write = await rest("POST", "clients?select=id", {
			token: expiredToken,
			body: scratchClient({
				workspace_id: workspaceExpired,
				owner_id: EXPIRED,
			}),
		});
		expectReadOnly(write);
	});

	it("ignores a foreign owner_id on a workspace-anchored insert (C1)", async () => {
		// The bypass that was found in review: `clients_insert` only checks
		// membership, so the expired owner may claim an active owner_id. The
		// guard must judge by the workspace owner and still refuse.
		const write = await rest("POST", "clients?select=id", {
			token: expiredToken,
			body: scratchClient({
				workspace_id: workspaceExpired,
				owner_id: TRIAL,
			}),
		});
		expectReadOnly(write);
	});

	it("refuses a member writing into an expired owner's workspace", async () => {
		const write = await rest("POST", "clients?select=id", {
			token: memberToken,
			body: scratchClient({
				workspace_id: workspaceExpired,
				owner_id: MEMBER,
			}),
		});
		expectReadOnly(write);
	});

	it("judges UPDATE on the existing row, not the payload", async () => {
		// Seed a real row in the expired workspace with service_role, then try
		// to edit it as the (expired) owner.
		const seeded = await admin(
			"POST",
			"clients?select=id",
			scratchClient({
				workspace_id: workspaceExpired,
				owner_id: EXPIRED,
				name: "Ent guard seeded",
			}),
		);
		expect(seeded.status, seeded.text).toBe(201);
		const id = (rows(seeded.body)[0] as { id: string }).id;

		const edited = await rest("PATCH", `clients?id=eq.${id}&select=id`, {
			token: expiredToken,
			body: { name: "Ent guard edited" },
		});
		expectReadOnly(edited);
		await admin("DELETE", `clients?id=eq.${id}`);
	});

	it("forbids a member rewriting workspaces.owner_id", async () => {
		const transfer = await rest(
			"PATCH",
			`workspaces?id=eq.${workspaceExpired}&select=owner_id`,
			{ token: memberToken, body: { owner_id: TRIAL } },
		);
		const landed = rows(transfer.body)[0] as { owner_id: string } | undefined;
		if (transfer.status === 200 && landed) {
			// If RLS allowed the row through, the guard must have blocked the
			// change; either way the owner must be unchanged.
			expect(landed.owner_id, transfer.text).toBe(EXPIRED);
		} else {
			expect(transfer.status, transfer.text).toBe(403);
		}
	});

	it("refuses an expired owner's DELETE of an existing row", async () => {
		const seeded = await admin(
			"POST",
			"clients?select=id",
			scratchClient({
				workspace_id: workspaceExpired,
				owner_id: EXPIRED,
				name: "Ent guard delete",
			}),
		);
		expect(seeded.status, seeded.text).toBe(201);
		const id = (rows(seeded.body)[0] as { id: string }).id;

		const removed = await rest("DELETE", `clients?id=eq.${id}&select=id`, {
			token: expiredToken,
		});
		expectReadOnly(removed);

		// The row survived; clean it up with service_role.
		const stillThere = await admin("GET", `clients?id=eq.${id}&select=id`);
		expect(rows(stillThere.body).length, stillThere.text).toBe(1);
		await admin("DELETE", `clients?id=eq.${id}`);
	});

	it("still allows a live-trial owner to write", async () => {
		const write = await rest("POST", "clients?select=id", {
			token: trialToken,
			body: scratchClient({
				workspace_id: workspaceTrial,
				owner_id: TRIAL,
			}),
		});
		expect(write.status, write.text).toBe(201);
		const id = (rows(write.body)[0] as { id: string }).id;
		await admin("DELETE", `clients?id=eq.${id}`);
	});

	it("never gates service_role writes", async () => {
		const write = await admin(
			"POST",
			"clients?select=id",
			scratchClient({
				workspace_id: workspaceExpired,
				owner_id: EXPIRED,
			}),
		);
		expect(write.status, write.text).toBe(201);
		const id = (rows(write.body)[0] as { id: string }).id;
		await admin("DELETE", `clients?id=eq.${id}`);
	});
});
