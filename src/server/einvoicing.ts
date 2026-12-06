import { parseFeatureFlag } from "#/features/einvoicing/flag";
import { getServerEnv } from "./env";

/**
 * Server-side read of the e-invoicing flag (default false).
 *
 * Honours the non-prefixed `EINVOICING_ENABLED` (API, scheduler, server paths)
 * and the client-safe `VITE_EINVOICING_ENABLED` mirror, so setting either to a
 * truthy string enables the server side. The client UI reads only the VITE_
 * mirror through `#/features/einvoicing/flag`.
 */
export function isEInvoicingEnabled(): boolean {
	return (
		parseFeatureFlag(getServerEnv("EINVOICING_ENABLED")) ||
		parseFeatureFlag(getServerEnv("VITE_EINVOICING_ENABLED"))
	);
}
