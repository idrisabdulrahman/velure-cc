/**
 * EML-08: a buyer who replies to an invoice or reminder email must reach the
 * seller, not the platform's no-reply sender. Every buyer-facing send attaches
 * the seller's own address as `Reply-To` when the invoice snapshot carries one;
 * when it does not, the send omits the header rather than inventing an address
 * (the provider then falls back to `From`, which is still better than a bounce).
 *
 * The address comes from the invoice's own compliance snapshot
 * (`compliance.seller.email`) — server-derived, never from the request — so a
 * caller cannot redirect a reply to an arbitrary mailbox.
 */
export function resolveSellerReplyTo(invoice: {
	compliance?: { seller?: { email?: unknown } | null } | null;
}): string | undefined {
	const raw = invoice.compliance?.seller?.email;
	if (typeof raw !== "string") return undefined;
	const email = raw.trim();
	// Cheap shape check: the value is written by the app, but a blank or
	// half-filled profile field must never make Resend reject the whole send.
	return email.length > 3 && email.includes("@") ? email : undefined;
}

/**
 * The seller's customer-facing name from the invoice's own compliance snapshot,
 * preferring the trading name over the legal name. Used to attribute a
 * buyer-facing email to the business it is on behalf of; `undefined` when the
 * snapshot carries neither.
 */
export function resolveSellerDisplayName(invoice: {
	compliance?: unknown;
}): string | undefined {
	const compliance = invoice.compliance;
	if (
		!compliance ||
		typeof compliance !== "object" ||
		Array.isArray(compliance)
	) {
		return undefined;
	}
	const seller = (compliance as { seller?: unknown }).seller;
	if (!seller || typeof seller !== "object" || Array.isArray(seller)) {
		return undefined;
	}
	const record = seller as Record<string, unknown>;
	const trading =
		typeof record.tradingName === "string" ? record.tradingName.trim() : "";
	const legal =
		typeof record.legalName === "string" ? record.legalName.trim() : "";
	return trading || legal || undefined;
}
