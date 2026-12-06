import { createHash } from "node:crypto";
import type { Supabase } from "#/server/data/workspaces";

export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

export class RequestBodyTooLargeError extends Error {
	constructor() {
		super("Request body is too large.");
		this.name = "RequestBodyTooLargeError";
	}
}

function sha256(value: string) {
	return createHash("sha256").update(value).digest("hex");
}

export function safeErrorDetails(error: unknown) {
	if (!(error instanceof Error)) return { name: "UnknownError" };
	const cause = error.cause;
	const code =
		typeof cause === "object" && cause && "code" in cause
			? String((cause as { code?: unknown }).code)
			: undefined;
	return code ? { name: error.name, code } : { name: error.name };
}

export async function consumeFixedWindowRateLimit(
	client: Supabase,
	namespace: string,
	identifier: string,
	limit: number,
	windowSeconds: number,
	now = Date.now(),
) {
	const windowStart =
		Math.floor(now / (windowSeconds * 1000)) * windowSeconds * 1000;
	const { data, error } = await client.rpc("consume_public_rate_limit", {
		input_key_hash: sha256(`${namespace}:${identifier}`),
		input_limit: limit,
		input_window_start: new Date(windowStart).toISOString(),
	});
	if (error) throw error;
	return data === true;
}

/**
 * Consume a fixed-window allowance for BOTH a user and their workspace in one
 * call. The workspace window is skipped when the user window already refused,
 * so a blocked caller costs one subrequest. Returns true only when both pass.
 *
 * Shared by the authenticated, provider-backed routes (AI draft, invoice send)
 * so the two tiers are identical everywhere and never diverge.
 */
export async function consumeUserAndWorkspaceRateLimit(
	client: Supabase,
	namespace: string,
	userId: string,
	workspaceId: string,
	limits: { userLimit: number; workspaceLimit: number; windowSeconds: number },
	now = Date.now(),
): Promise<boolean> {
	const userAllowed = await consumeFixedWindowRateLimit(
		client,
		`${namespace}-user`,
		userId,
		limits.userLimit,
		limits.windowSeconds,
		now,
	);
	if (!userAllowed) return false;
	return consumeFixedWindowRateLimit(
		client,
		`${namespace}-workspace`,
		workspaceId,
		limits.workspaceLimit,
		limits.windowSeconds,
		now,
	);
}

/**
 * Consume a fixed-window allowance for a share token AND the caller IP (when
 * one is known). The IP window is skipped when the token window already
 * refused. Shared by the public invoice endpoints; token-only callers pass a
 * null/undefined IP and get the token tier alone.
 */
export async function consumeTokenAndIpRateLimit(
	client: Supabase,
	namespace: string,
	token: string,
	clientIp: string | null | undefined,
	limits: { tokenLimit: number; ipLimit: number; windowSeconds: number },
	now = Date.now(),
): Promise<boolean> {
	const tokenAllowed = await consumeFixedWindowRateLimit(
		client,
		`${namespace}-token`,
		token,
		limits.tokenLimit,
		limits.windowSeconds,
		now,
	);
	if (!tokenAllowed) return false;
	const ip = clientIp?.trim();
	if (!ip) return true;
	return consumeFixedWindowRateLimit(
		client,
		`${namespace}-ip`,
		ip,
		limits.ipLimit,
		limits.windowSeconds,
		now,
	);
}

export function getClientIp(request: Request) {
	// On Cloudflare, x-forwarded-for starts with the client-supplied value
	// (Cloudflare appends the real one), so it is spoofable. The edge-set
	// CF-Connecting-IP is authoritative; fall back to the LAST forwarded
	// entry, then x-real-ip.
	const connecting = request.headers.get("cf-connecting-ip")?.trim();
	if (connecting) return connecting;
	const forwardedFor = request.headers.get("x-forwarded-for");
	if (forwardedFor) {
		const entries = forwardedFor.split(",").map((entry) => entry.trim());
		const last = entries.at(-1);
		if (last) return last;
	}
	return request.headers.get("x-real-ip")?.trim() || null;
}

export async function readRequestText(request: Request) {
	const contentLength = Number(request.headers.get("content-length"));
	if (
		Number.isFinite(contentLength) &&
		contentLength > MAX_WEBHOOK_BODY_BYTES
	) {
		throw new RequestBodyTooLargeError();
	}

	if (!request.body) return "";

	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const result = await reader.read();
			if (result.done) break;
			total += result.value.byteLength;
			if (total > MAX_WEBHOOK_BODY_BYTES) {
				await reader.cancel();
				throw new RequestBodyTooLargeError();
			}
			chunks.push(result.value);
		}
	} finally {
		reader.releaseLock();
	}

	const body = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(body);
}
