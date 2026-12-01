import { afterEach, describe, expect, it } from "vitest";
import { formatInvoiceDate } from "./format";

const originalTimezone = process.env.TZ;

afterEach(() => {
	if (originalTimezone === undefined) {
		delete process.env.TZ;
	} else {
		process.env.TZ = originalTimezone;
	}
});

describe("formatInvoiceDate calendar dates", () => {
	it("keeps a stored date on the same day west of UTC", () => {
		// REL-05: a stored date-only value is UTC midnight. On a negative-offset
		// device, local getters would print the previous day (30/11 for 01/12).
		process.env.TZ = "America/Los_Angeles";
		expect(new Date("2026-12-01").getDate()).toBe(30);

		expect(formatInvoiceDate("2026-12-01", "ng")).toBe("01/12/2026");
		expect(formatInvoiceDate("2026-12-01", "us")).toBe("12/1/2026");
		expect(formatInvoiceDate("2026-12-01", "iso")).toBe("2026-12-01");
	});

	it("does not shift the day on an eastern timezone either", () => {
		process.env.TZ = "Africa/Lagos";
		expect(formatInvoiceDate("2026-12-01", "ng")).toBe("01/12/2026");
		expect(formatInvoiceDate("2026-12-01", "iso")).toBe("2026-12-01");
	});

	it("still formats a real timestamp in the viewer's timezone", () => {
		process.env.TZ = "UTC";
		expect(formatInvoiceDate(0, "iso")).toBe("1970-01-01");
	});
});
