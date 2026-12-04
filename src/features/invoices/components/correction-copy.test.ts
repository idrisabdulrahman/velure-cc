import { describe, expect, it } from "vitest";
import { GRACE_DELETE_CODE } from "#/features/invoices/versions";
import {
	correctionErrorMessage,
	GRACE_DELETE_REFUSAL_COPY,
	graceDeleteRefusalMessage,
} from "./correction-copy";

describe("grace-delete refusal copy", () => {
	it("has a distinct, code-free message for every stable code", () => {
		const messages = Object.values(GRACE_DELETE_REFUSAL_COPY);
		for (const message of messages) {
			expect(message.trim().length).toBeGreaterThan(0);
			// The stable code is internal; it must never be shown to the operator.
			expect(message).not.toContain("INVOICE_DELETE_");
		}
		// No two codes collapse to the same explanation.
		expect(new Set(messages).size).toBe(messages.length);
	});

	it.each([
		[GRACE_DELETE_CODE.delivered, "was delivered"],
		[GRACE_DELETE_CODE.hasPayments, "has payments"],
		[GRACE_DELETE_CODE.windowExpired, "grace window"],
		[GRACE_DELETE_CODE.windowUnknown, "issue time"],
		[GRACE_DELETE_CODE.hasHistory, "carries history"],
		[GRACE_DELETE_CODE.notIssued, "Only an issued"],
	])("maps %s to its own copy", (code, fragment) => {
		const message = graceDeleteRefusalMessage(
			new Error(`${code}: raw server detail that must not leak`),
		);
		expect(message).toContain(fragment);
		expect(message).not.toContain("raw server detail");
	});

	it("falls back to neutral copy for an unknown or non-Error failure", () => {
		expect(graceDeleteRefusalMessage(new Error("boom"))).toBe(
			"This invoice could not be deleted. Cancel or correct it instead.",
		);
		expect(graceDeleteRefusalMessage(undefined)).toBe(
			"This invoice could not be deleted. Cancel or correct it instead.",
		);
	});
});

describe("correction error copy", () => {
	it("explains the not-issued refusal without leaking the code", () => {
		const message = correctionErrorMessage(
			new Error("INVOICE_NOT_ISSUED: only issued invoices are corrected"),
		);
		expect(message).toContain("issued invoice");
		expect(message).not.toContain("INVOICE_NOT_ISSUED");
	});

	it("never echoes an unknown server message", () => {
		const message = correctionErrorMessage(
			new Error('relation "invoices" does not exist'),
		);
		expect(message).not.toContain("relation");
		expect(message).toContain("Could not save the correction");
	});
});
