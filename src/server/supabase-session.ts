import { importJWK, SignJWT } from "jose";
import { getAuthSessionFromRequest } from "#/server/security-stepup";

type MintedSession = {
	accessToken: string;
	expiresAt: number;
	invoiclyUserId: string;
};

export async function mintSupabaseAccessToken(
	request: Request,
): Promise<MintedSession | null> {
	const session = await getAuthSessionFromRequest(request);
	const userId = session?.user.id;
	if (!userId) return null;

	// A session that exists before the address was confirmed must not reach
	// tenant data. `requireEmailVerification` blocks the password sign-in that
	// would create one, and the UI gates unverified sessions, but a session
	// minted earlier (pre-deploy cookie, a social login whose provider omitted
	// `email_verified`) would otherwise still obtain a Supabase JWT and bypass
	// both. Deny at the trust boundary, not just in the UI.
	if (session?.user.emailVerified === false) return null;
	// AUTH-11/12: PostgREST accepts this bearer token until `exp`, independent
	// of the Better Auth session. A browser caches it, so a sign-out in another
	// tab (or a cleared cookie) would otherwise keep writing for the token's
	// whole lifetime. Five minutes bounds that window; the client re-mints
	// every four and drops the client on a 401 so the loss is visible. Keep
	// these two numbers in step: `SESSION_REFRESH_MS` in lib/supabase-session.
	const SUPABASE_SESSION_TTL_SECONDS = 5 * 60;
	const expiresAt =
		Math.floor(Date.now() / 1000) + SUPABASE_SESSION_TTL_SECONDS;
	const privateJwk = process.env.SUPABASE_JWT_PRIVATE_JWK;
	const legacySecret = process.env.SUPABASE_JWT_SECRET;
	if (!privateJwk && !legacySecret) {
		throw new Error(
			"Configure SUPABASE_JWT_PRIVATE_JWK or SUPABASE_JWT_SECRET",
		);
	}
	const parsedJwk = privateJwk
		? (JSON.parse(privateJwk) as Record<string, unknown>)
		: null;
	if (privateJwk && typeof parsedJwk?.kid !== "string") {
		throw new Error(
			"SUPABASE_JWT_PRIVATE_JWK must include its Supabase key kid",
		);
	}
	const token = new SignJWT({
		sub: userId,
		// `invoicly_user_id` is the tenant claim `app.current_user_id()` reads
		// (migration 20261122000000). The transitional `velure_user_id` alias
		// was retired once the cutover was verified
		// (migration 20261125000002).
		invoicly_user_id: userId,
		role: "authenticated",
		aud: "authenticated",
	})
		.setIssuedAt()
		.setExpirationTime(expiresAt);
	const accessToken = privateJwk
		? await token
				.setProtectedHeader({
					alg: "ES256",
					kid: parsedJwk?.kid as string,
					typ: "JWT",
				})
				.sign(
					await importJWK(
						{
							...parsedJwk,
							key_ops: ["sign"],
						},
						"ES256",
					),
				)
		: await token
				.setProtectedHeader({ alg: "HS256", typ: "JWT" })
				.sign(new TextEncoder().encode(legacySecret));
	return { accessToken, expiresAt, invoiclyUserId: userId };
}
