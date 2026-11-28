import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { Database } from "#/types/database.types";

/**
 * A10 — browser-side Supabase session.
 *
 * The bridge route (`POST /api/auth/supabase-session`) verifies the Better
 * Auth session server-side and mints a Supabase JWT whose invoicly_user_id ==
 * the app user id. This hook mints once per user (cached for the token's
 * lifetime) and builds a USER-scoped Supabase client so every PostgREST call
 * goes through RLS.
 */

type MintedSession = {
	accessToken: string;
	expiresAt: number;
	invoiclyUserId: string;
};

/**
 * A failed bridge call carries its HTTP status so callers can tell "the
 * session is gone" (401) apart from a transient failure (500, network). Only
 * the former should drop the cached client.
 */
export class SupabaseSessionError extends Error {
	readonly status: number;
	constructor(message: string, status: number) {
		super(message);
		this.name = "SupabaseSessionError";
		this.status = status;
	}
}

async function mintSession(): Promise<MintedSession> {
	const res = await fetch("/api/auth/supabase-session", {
		method: "POST",
		headers: { "content-type": "application/json" },
	});
	if (!res.ok) {
		let detail = `bridge returned ${res.status}`;
		try {
			const body = (await res.json()) as { error?: string };
			if (body.error) detail = body.error;
		} catch {
			/* non-JSON error body */
		}
		throw new SupabaseSessionError(detail, res.status);
	}
	const body = (await res.json()) as {
		ok: boolean;
		accessToken: string;
		expiresAt: number;
		invoiclyUserId: string;
	};
	if (!body.ok || !body.accessToken) {
		throw new Error("Bridge did not return a session.");
	}
	return body;
}

function buildUserScopedClient(accessToken: string): SupabaseClient<Database> {
	const url = import.meta.env.VITE_SUPABASE_URL;
	const anonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
	if (!url || !anonKey) {
		throw new Error(
			"Missing VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY",
		);
	}
	return createClient<Database>(url, anonKey, {
		global: {
			headers: { Authorization: `Bearer ${accessToken}` },
		},
		auth: {
			autoRefreshToken: false,
			detectSessionInUrl: false,
			persistSession: false,
		},
	});
}

/**
 * Mint (and cache) the Supabase session for the given user. Disabled when no
 * user id is provided; the bridge renews the JWT before expiry.
 */
export function useSupabaseSession(userId: string | null | undefined) {
	// The server JWT expires after 5 minutes (AUTH-11/12); re-mint shortly
	// before so an active tab always holds a live token. Keep in step with
	// `SUPABASE_SESSION_TTL_SECONDS` in server/supabase-session.ts.
	const refreshInterval = 4 * 60 * 1000;
	const { data, error, isPending, isError } = useQuery({
		queryKey: ["supabase-session", userId ?? "none"],
		queryFn: mintSession,
		enabled: Boolean(userId),
		staleTime: refreshInterval,
		refetchInterval: refreshInterval,
		// A sign-out in another tab clears the Better Auth cookie but cannot
		// reach this tab's cached JWT. Re-mint on focus so the loss is noticed
		// instead of silently writing under a dead session (AUTH-11/12).
		refetchOnWindowFocus: true,
		retry: 1,
	});

	// A 401 means the Better Auth session behind the bridge is gone. Stop
	// handing out a usable client so writes fail visibly instead of landing
	// under a cached token.
	const sessionExpired =
		error instanceof SupabaseSessionError && error.status === 401;

	const client = useMemo(() => {
		if (sessionExpired) return null;
		if (!data?.accessToken) return null;
		try {
			return buildUserScopedClient(data.accessToken);
		} catch {
			return null;
		}
	}, [data?.accessToken, sessionExpired]);
	const clientConfigError =
		data?.accessToken &&
		(!import.meta.env.VITE_SUPABASE_URL ||
			!import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY)
			? new Error("Missing VITE_SUPABASE_URL or VITE_SUPABASE_PUBLISHABLE_KEY")
			: null;

	return {
		client,
		invoiclyUserId: data?.invoiclyUserId ?? null,
		isPending,
		isError,
		sessionExpired,
		error: error ?? clientConfigError,
	};
}
