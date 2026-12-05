import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * G1 migration contract: the party-address and product-code columns are ADDITIVE
 * and OPTIONAL, and the one backfill is conservative. These tests pin the
 * migration so a future edit cannot (a) make a new field required, (b) rewrite
 * or drop existing user data, or (c) parse a free-text address into parts.
 */

const migrationsDir = fileURLToPath(
	new URL("../../../supabase/migrations", import.meta.url),
);

const MIGRATION_FILE = "20261206000000_party_address_and_product_codes.sql";
const sql = readFileSync(join(migrationsDir, MIGRATION_FILE), "utf8");

const reversalIndex = sql.indexOf("-- Reversal");
const upSql = reversalIndex === -1 ? sql : sql.slice(0, reversalIndex);
const reversalSql = reversalIndex === -1 ? "" : sql.slice(reversalIndex);

/** Statement-shape checks must only ever see executable SQL. */
const sqlBody = upSql
	.split("\n")
	.filter((line) => !line.trimStart().startsWith("--"))
	.join("\n");

function firstUpdateStatement(body: string): string {
	const start = body.search(/\bupdate\b/i);
	expect(start).toBeGreaterThanOrEqual(0);
	const semicolon = body.indexOf(";", start);
	return body.slice(start, semicolon === -1 ? body.length : semicolon);
}

const CLIENTS_COLUMNS = [
	"street_name",
	"city_name",
	"region",
	"sub_region",
	"postal_zone",
	"country_code",
];
const WORKSPACES_COLUMNS = [
	"street_name",
	"city_name",
	"region",
	"sub_region",
	"postal_zone",
];
const PRODUCTS_COLUMNS = ["code", "hsn_code", "category"];

/** The `alter table public.<table>` block body (up to the next statement). */
function alterBlock(table: string): string {
	const start = upSql.search(
		new RegExp(`alter table public\\.${table}\\b`, "i"),
	);
	expect(start, `missing alter table for ${table}`).toBeGreaterThanOrEqual(0);
	const end = upSql.indexOf(";", start);
	return upSql.slice(start, end === -1 ? upSql.length : end);
}

describe("G1 party-address and product-code migration", () => {
	it("exists with the expected timestamped name", () => {
		expect(
			readdirSync(migrationsDir).filter((file) => file === MIGRATION_FILE),
		).toHaveLength(1);
		expect(MIGRATION_FILE).toMatch(
			/^20261206000000_party_address_and_product_codes\.sql$/,
		);
	});

	it("adds every generic party-address column to clients", () => {
		const block = alterBlock("clients");
		for (const column of CLIENTS_COLUMNS) {
			expect(block).toMatch(new RegExp(`add column ${column} text`));
		}
	});

	it("adds every generic party-address column to workspaces", () => {
		const block = alterBlock("workspaces");
		for (const column of WORKSPACES_COLUMNS) {
			expect(block).toMatch(new RegExp(`add column ${column} text`));
		}
		// workspaces already has country_code; this migration must not add it.
		expect(block).not.toMatch(/add column country_code/);
	});

	it("adds code/hsn_code/category to products and keeps unit_name", () => {
		const block = alterBlock("products");
		for (const column of PRODUCTS_COLUMNS) {
			expect(block).toMatch(new RegExp(`add column ${column} text`));
		}
		// unit_name stays the unit of measure (it maps to price_unit).
		expect(upSql).not.toMatch(/drop column unit_name/i);
	});

	it("makes every added column optional (no NOT NULL, no default)", () => {
		for (const table of ["clients", "workspaces", "products"]) {
			const block = alterBlock(table);
			expect(block.toLowerCase()).not.toContain("not null");
			expect(block).not.toMatch(/\bdefault\b/i);
		}
	});

	it("never deletes, inserts or alters an existing column", () => {
		expect(upSql).not.toMatch(/delete\s+from/i);
		expect(upSql).not.toMatch(/truncate/i);
		expect(upSql).not.toMatch(/insert\s+into/i);
		expect(upSql).not.toMatch(/alter column/i);
		// The preserved printable/free-text columns are never dropped.
		expect(upSql).not.toMatch(/drop column billing_address/i);
		expect(upSql).not.toMatch(/drop column\s+address\b/i);
	});

	it("performs exactly one UPDATE whose set clause writes only `region`", () => {
		expect(sqlBody.match(/\bupdate\b/gi)).toHaveLength(1);
		const statement = firstUpdateStatement(sqlBody);
		const setStart = statement.search(/\bset\b/i);
		const setClause = statement.slice(setStart).replace(/^\s*set\s+/i, "");
		const targets = [...setClause.matchAll(/(?:^|,)\s*([a-z_]+)\s*=/gi)].map(
			(match) => match[1],
		);
		expect(targets).toEqual(["region"]);
	});

	it("backfills conservatively from the structured address_state only", () => {
		const statement = firstUpdateStatement(sqlBody);
		// Confident mapping: the dedicated structured column, trimmed.
		expect(statement).toMatch(/btrim\(address_state\)/);
		// Selective and re-runnable: only rows that still have no region.
		expect(statement).toMatch(/where region is null/);
		expect(statement).toMatch(/address_state is not null/);
		// NEVER parse free text: neither `address` (workspaces) nor
		// `billing_address` (clients) is read by the backfill.
		expect(statement).not.toMatch(/\baddress\b/i);
		expect(statement).not.toContain("billing_address");
	});

	it("leaves RLS untouched (same tables, no policy or grant change)", () => {
		expect(upSql).not.toMatch(/row level security/i);
		expect(upSql).not.toMatch(/create policy/i);
		expect(upSql).not.toMatch(/\bgrant\b/i);
		expect(upSql).not.toMatch(/\brevoke\b/i);
	});

	it("documents a comment-only reversal that drops exactly the added columns", () => {
		for (const column of [
			...CLIENTS_COLUMNS,
			...WORKSPACES_COLUMNS,
			...PRODUCTS_COLUMNS,
		]) {
			expect(reversalSql).toMatch(new RegExp(`drop column ${column}`));
		}
		const reversalStatements = reversalSql
			.split("\n")
			.filter((line) => line.trim().length > 0)
			.filter((line) => !line.trim().startsWith("--"));
		expect(reversalStatements).toEqual([]);
	});
});
