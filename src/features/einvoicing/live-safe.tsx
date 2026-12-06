import type { ReactNode } from "react";
import { isEInvoicingEnabled } from "./flag";

/**
 * Renders `children` only when the e-invoicing flag is on (default off), so the
 * mock/NRS sandbox surfaces can be gated without deleting the V2 code.
 */
export function EInvoicingOnly({ children }: { children: ReactNode }) {
	if (!isEInvoicingEnabled()) return null;
	return <>{children}</>;
}
