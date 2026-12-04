import {
	GRACE_DELETE_CODE,
	type GraceDeleteCode,
} from "#/features/invoices/versions";

/**
 * M3b — the copy for the correction and grace-delete surfaces.
 *
 * Kept pure and separate from the components so the stable server refusal codes
 * translate in ONE place and are unit-testable. Every message is workspace-safe:
 * no SQL, no raw Postgres text, no stack traces (AGENTS.md § 8). An unknown code
 * falls back to a neutral message rather than echoing the server string.
 */
export const GRACE_DELETE_REFUSAL_COPY: Record<GraceDeleteCode, string> = {
	[GRACE_DELETE_CODE.allowed]: "This invoice is eligible for deletion.",
	[GRACE_DELETE_CODE.notIssued]:
		"Only an issued, never-delivered invoice can be deleted here.",
	[GRACE_DELETE_CODE.delivered]:
		"This invoice was delivered, so it cannot be deleted. Cancel or correct it instead.",
	[GRACE_DELETE_CODE.hasPayments]:
		"This invoice has payments and cannot be deleted. Cancel or correct it instead.",
	[GRACE_DELETE_CODE.hasHistory]:
		"This invoice carries history and cannot be deleted. Cancel or correct it instead.",
	[GRACE_DELETE_CODE.windowExpired]:
		"The 24-hour grace window to delete this invoice has passed. Cancel or correct it instead.",
	[GRACE_DELETE_CODE.windowUnknown]:
		"The issue time of this invoice is unknown, so it cannot be deleted here.",
};

const UNKNOWN_GRACE_DELETE_REFUSAL =
	"This invoice could not be deleted. Cancel or correct it instead.";

const CORRECTION_NOT_ISSUED =
	"Only an issued invoice can be corrected by version. Save it, then issue it first.";
const CORRECTION_UNKNOWN =
	"Could not save the correction. Check your connection and try again.";

/**
 * Extract the stable `INVOICE_DELETE_*` code from a thrown error and return the
 * mapped refusal copy. The raw server string is deliberately never returned.
 */
export function graceDeleteRefusalMessage(error: unknown): string {
	const raw =
		error instanceof Error
			? error.message
			: typeof error === "string"
				? error
				: "";
	const match = raw.match(/INVOICE_DELETE_[A-Z_]+/);
	const code = match?.[0] as GraceDeleteCode | undefined;
	if (code && code in GRACE_DELETE_REFUSAL_COPY) {
		return GRACE_DELETE_REFUSAL_COPY[code];
	}
	return UNKNOWN_GRACE_DELETE_REFUSAL;
}

/**
 * Map a correction failure to safe copy. The only server code the correct RPC
 * raises that has a distinct user action is `INVOICE_NOT_ISSUED`; everything
 * else is a generic, non-leaking failure.
 */
export function correctionErrorMessage(error: unknown): string {
	const raw =
		error instanceof Error
			? error.message
			: typeof error === "string"
				? error
				: "";
	if (raw.includes("INVOICE_NOT_ISSUED")) return CORRECTION_NOT_ISSUED;
	return CORRECTION_UNKNOWN;
}
