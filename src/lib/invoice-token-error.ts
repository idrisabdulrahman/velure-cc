/**
 * M2-2 — typed failure for `mintInvoiceToken`.
 *
 * The public token can only be minted by the `public.mint_invoice_token` RPC
 * once an invoice is issued (the C2 guard makes `token` immutable). The RPC can
 * refuse with a stable code; this error carries it so the send route can answer
 * with a real status instead of a silent 409 dead-end.
 *
 * Codes:
 *   * `CAPABILITY_REQUIRED` — the workspace owner's plan does not grant
 *     delivery; the caller must not obtain a live link.
 *   * `TOKEN_MINT_FAILED`   — any other RPC failure (transient, missing row).
 */
export class InvoiceTokenMintError extends Error {
	readonly code: "CAPABILITY_REQUIRED" | "TOKEN_MINT_FAILED";

	constructor(
		code: "CAPABILITY_REQUIRED" | "TOKEN_MINT_FAILED",
		message: string,
	) {
		super(message);
		this.name = "InvoiceTokenMintError";
		this.code = code;
	}
}
