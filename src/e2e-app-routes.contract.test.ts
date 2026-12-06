import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The authenticated app specs walk `APP_ROUTES`; a shell route missing from the
 * list is never audited. `/pipeline` (Pro) was absent.
 */
const helpers = readFileSync(
	fileURLToPath(new URL("../e2e/app/helpers.ts", import.meta.url)),
	"utf8",
);

describe("e2e app route inventory", () => {
	it("includes the pipeline shell route", () => {
		expect(helpers).toContain('"/pipeline"');
	});
});
