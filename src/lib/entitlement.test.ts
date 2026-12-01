import { describe, expect, it } from "vitest";
import {
	type AccountEntitlement,
	DAY_MS,
	effectiveStatus,
	entitlementDisplayStatus,
	isReminderSendingAllowed,
	isTrialActive,
	isTrialInvoiceCapReached,
	isWriteBlocked,
	readOnlyReason,
	TRIAL_DAYS,
	TRIAL_INVOICE_CAP,
	trialDaysRemaining,
} from "./entitlement";

const NOW = Date.parse("2026-11-27T12:00:00.000Z");
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function entitlement(
	overrides: Partial<AccountEntitlement> = {},
): AccountEntitlement {
	return {
		ownerId: "owner-1",
		status: "trial",
		trialStartedAt: iso(-DAY_MS),
		trialEndsAt: iso(13 * DAY_MS),
		plan: null,
		paidUntil: null,
		createdAt: iso(-DAY_MS),
		updatedAt: iso(-DAY_MS),
		...overrides,
	};
}

describe("trial length", () => {
	it("is 14 days", () => {
		expect(TRIAL_DAYS).toBe(14);
	});
});

describe("effectiveStatus", () => {
	it("keeps a live trial as trial", () => {
		expect(effectiveStatus(entitlement(), NOW)).toBe("trial");
	});

	it("flips a lapsed trial to expired", () => {
		expect(effectiveStatus(entitlement({ trialEndsAt: iso(-1) }), NOW)).toBe(
			"expired",
		);
	});

	it("treats an active period with no end date as expired, matching the guard", () => {
		// The DB guard rejects a NULL `paid_until`; the UI must not show a
		// never-expiring "Pro" while every write fails closed.
		expect(
			effectiveStatus(entitlement({ status: "active", paidUntil: null }), NOW),
		).toBe("expired");
	});

	it("keeps an active period that has not lapsed", () => {
		expect(
			effectiveStatus(
				entitlement({ status: "active", paidUntil: iso(DAY_MS) }),
				NOW,
			),
		).toBe("active");
	});

	it("flips a lapsed active period to expired", () => {
		expect(
			effectiveStatus(
				entitlement({ status: "active", paidUntil: iso(-DAY_MS) }),
				NOW,
			),
		).toBe("expired");
	});

	it("never expires an internal account", () => {
		expect(
			effectiveStatus(
				entitlement({
					status: "internal",
					trialEndsAt: iso(-999 * DAY_MS),
					paidUntil: null,
				}),
				NOW,
			),
		).toBe("internal");
	});
});

describe("isWriteBlocked", () => {
	it("does not block an unknown entitlement (the DB guard decides)", () => {
		expect(isWriteBlocked(null, NOW)).toBe(false);
		expect(isWriteBlocked(undefined, NOW)).toBe(false);
	});

	it("does not block a live trial, an active period or internal", () => {
		expect(isWriteBlocked(entitlement(), NOW)).toBe(false);
		expect(
			isWriteBlocked(
				entitlement({ status: "active", paidUntil: iso(DAY_MS) }),
				NOW,
			),
		).toBe(false);
		expect(isWriteBlocked(entitlement({ status: "internal" }), NOW)).toBe(
			false,
		);
	});

	it("blocks a lapsed trial and a lapsed active period", () => {
		expect(isWriteBlocked(entitlement({ trialEndsAt: iso(-1) }), NOW)).toBe(
			true,
		);
		expect(
			isWriteBlocked(
				entitlement({ status: "active", paidUntil: iso(-DAY_MS) }),
				NOW,
			),
		).toBe(true);
	});
});

describe("trialDaysRemaining", () => {
	it("rounds up partial days", () => {
		expect(
			trialDaysRemaining(entitlement({ trialEndsAt: iso(1.5 * DAY_MS) }), NOW),
		).toBe(2);
	});

	it("reports whole days left", () => {
		expect(
			trialDaysRemaining(entitlement({ trialEndsAt: iso(13 * DAY_MS) }), NOW),
		).toBe(13);
	});

	it("is zero once lapsed or when not on a trial", () => {
		expect(
			trialDaysRemaining(entitlement({ trialEndsAt: iso(-DAY_MS) }), NOW),
		).toBe(0);
		expect(trialDaysRemaining(entitlement({ status: "internal" }), NOW)).toBe(
			0,
		);
		expect(trialDaysRemaining(null, NOW)).toBe(0);
	});
});

describe("trial invoice ceiling", () => {
	it("is 10 invoices", () => {
		expect(TRIAL_INVOICE_CAP).toBe(10);
	});

	it("is not reached while the count is unknown", () => {
		expect(isTrialInvoiceCapReached(entitlement())).toBe(false);
		expect(
			isTrialInvoiceCapReached(entitlement({ issuedInvoiceCount: null })),
		).toBe(false);
	});

	it("is reached at the cap and beyond, but not below it", () => {
		expect(
			isTrialInvoiceCapReached(entitlement({ issuedInvoiceCount: 9 })),
		).toBe(false);
		expect(
			isTrialInvoiceCapReached(
				entitlement({ issuedInvoiceCount: TRIAL_INVOICE_CAP }),
			),
		).toBe(true);
		expect(
			isTrialInvoiceCapReached(
				entitlement({ issuedInvoiceCount: TRIAL_INVOICE_CAP + 1 }),
			),
		).toBe(true);
	});

	it("only applies to a trial row", () => {
		expect(
			isTrialInvoiceCapReached(
				entitlement({ status: "active", issuedInvoiceCount: 999 }),
			),
		).toBe(false);
	});

	it("flips a live trial to expired once the cap is reached", () => {
		expect(
			effectiveStatus(
				entitlement({ issuedInvoiceCount: TRIAL_INVOICE_CAP }),
				NOW,
			),
		).toBe("expired");
		expect(
			isWriteBlocked(
				entitlement({ issuedInvoiceCount: TRIAL_INVOICE_CAP }),
				NOW,
			),
		).toBe(true);
	});

	it("lets an upgraded account write past the trial cap", () => {
		expect(
			effectiveStatus(
				entitlement({
					status: "active",
					paidUntil: iso(DAY_MS),
					issuedInvoiceCount: TRIAL_INVOICE_CAP,
				}),
				NOW,
			),
		).toBe("active");
	});
});

describe("readOnlyReason", () => {
	it("is null when writes are allowed or the row is unknown", () => {
		expect(readOnlyReason(null, NOW)).toBeNull();
		expect(readOnlyReason(entitlement(), NOW)).toBeNull();
		expect(
			readOnlyReason(
				entitlement({ status: "active", paidUntil: iso(DAY_MS) }),
				NOW,
			),
		).toBeNull();
		expect(readOnlyReason(entitlement({ status: "internal" }), NOW)).toBeNull();
	});

	it("distinguishes the invoice ceiling from a lapsed trial", () => {
		expect(
			readOnlyReason(
				entitlement({ issuedInvoiceCount: TRIAL_INVOICE_CAP }),
				NOW,
			),
		).toBe("invoice_limit");
		expect(readOnlyReason(entitlement({ trialEndsAt: iso(-1) }), NOW)).toBe(
			"trial_ended",
		);
		expect(
			readOnlyReason(
				entitlement({ status: "active", paidUntil: iso(-DAY_MS) }),
				NOW,
			),
		).toBe("plan_ended");
	});
});

describe("isReminderSendingAllowed", () => {
	it("fails open when the row is unknown", () => {
		expect(isReminderSendingAllowed(null, NOW)).toBe(true);
		expect(isReminderSendingAllowed(undefined, NOW)).toBe(true);
	});

	it("allows a live trial, an active period and internal", () => {
		expect(isReminderSendingAllowed(entitlement(), NOW)).toBe(true);
		expect(
			isReminderSendingAllowed(
				entitlement({ status: "active", paidUntil: iso(DAY_MS) }),
				NOW,
			),
		).toBe(true);
		expect(
			isReminderSendingAllowed(entitlement({ status: "internal" }), NOW),
		).toBe(true);
	});

	it("pauses a lapsed trial and a lapsed paid period", () => {
		expect(
			isReminderSendingAllowed(entitlement({ trialEndsAt: iso(-1) }), NOW),
		).toBe(false);
		expect(
			isReminderSendingAllowed(
				entitlement({ status: "active", paidUntil: iso(-DAY_MS) }),
				NOW,
			),
		).toBe(false);
	});

	it("does not pause a live trial that reached the invoice ceiling", () => {
		// Already-issued invoices should still be followed up until the clock
		// itself ends; only then does the sweep pause.
		expect(
			isReminderSendingAllowed(
				entitlement({ issuedInvoiceCount: TRIAL_INVOICE_CAP }),
				NOW,
			),
		).toBe(true);
	});
});

describe("small helpers", () => {
	it("isTrialActive mirrors the clock", () => {
		expect(isTrialActive(entitlement(), NOW)).toBe(true);
		expect(isTrialActive(entitlement({ trialEndsAt: iso(-1) }), NOW)).toBe(
			false,
		);
	});

	it("entitlementDisplayStatus is null only when the row is missing", () => {
		expect(entitlementDisplayStatus(null, NOW)).toBeNull();
		expect(entitlementDisplayStatus(entitlement(), NOW)).toBe("trial");
	});
});
