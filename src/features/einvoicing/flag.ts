/**
 * Single production flag for the e-invoicing / NRS surface.
 *
 * Default OFF. While OFF the live site renders no mock-sandbox submission UI,
 * no mock IRN/QR stamp in the customer PDF or email, and the submission API and
 * scheduler job refuse. The NRS/V2 code stays in the tree, gated here until the
 * real integration ships.
 *
 * This module is client-safe: it reads the Vite-exposed mirror
 * `VITE_EINVOICING_ENABLED` and must not import server-only env helpers. Server
 * callers read `#/server/einvoicing` (`isEInvoicingEnabled`), which also honours
 * the non-prefixed `EINVOICING_ENABLED`. Set both to `true` together in a
 * deployment that enables the feature.
 */

const TRUTHY = new Set(["1", "true", "yes", "on"]);

/** Truthiness parse shared by the client flag and the server reader. */
export function parseFeatureFlag(value: unknown): boolean {
	return TRUTHY.has(
		String(value ?? "")
			.trim()
			.toLowerCase(),
	);
}

/** Client-safe read of the flag. Default false when unset or unparsable. */
export function isEInvoicingEnabled(): boolean {
	return parseFeatureFlag(import.meta.env.VITE_EINVOICING_ENABLED);
}
