import { describe, expect, it } from "vitest";
import { resolveSellerReplyTo } from "./email-reply-to";

describe("resolveSellerReplyTo (EML-08)", () => {
	it("returns the seller's snapshotted address so buyers can reply", () => {
		expect(
			resolveSellerReplyTo({
				compliance: { seller: { email: "billing@acme.ng" } },
			}),
		).toBe("billing@acme.ng");
	});

	it("trims surrounding whitespace", () => {
		expect(
			resolveSellerReplyTo({
				compliance: { seller: { email: "  billing@acme.ng  " } },
			}),
		).toBe("billing@acme.ng");
	});

	it("omits a missing or malformed address instead of failing the send", () => {
		for (const invoice of [
			{},
			{ compliance: null },
			{ compliance: {} },
			{ compliance: { seller: null } },
			{ compliance: { seller: {} } },
			{ compliance: { seller: { email: "" } } },
			{ compliance: { seller: { email: "not-an-email" } } },
			{ compliance: { seller: { email: 42 } } },
		]) {
			expect(resolveSellerReplyTo(invoice)).toBeUndefined();
		}
	});
});
