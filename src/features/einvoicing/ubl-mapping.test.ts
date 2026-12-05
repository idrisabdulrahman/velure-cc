import { describe, expect, it } from "vitest";
import {
	mapStoredPostalAddress,
	mapStoredProductIdentity,
} from "./ubl-mapping";

/**
 * G1 — the core -> UBL rename rules. The mapper is the single place the
 * stored, jurisdiction-neutral columns become the UBL field names a provider
 * adapter consumes, so these probes pin precedence, the legacy fallback and
 * the "never invent a field" rule.
 */

describe("mapStoredPostalAddress", () => {
	it("renames every generic column to its UBL field", () => {
		expect(
			mapStoredPostalAddress({
				street_name: "12 Marina Road",
				city_name: "Lagos",
				region: "Lagos",
				sub_region: "Lagos Island",
				postal_zone: "100001",
				country_code: "NG",
			}),
		).toEqual({
			street_name: "12 Marina Road",
			city_name: "Lagos",
			lga: "Lagos Island",
			state: "Lagos",
			postal_zone: "100001",
			country: "NG",
		});
	});

	it("works for a non-Nigerian party with no sub-region", () => {
		expect(
			mapStoredPostalAddress({
				street_name: "10 Downing Street",
				city_name: "London",
				region: "Greater London",
				postal_zone: "SW1A 2AA",
				country_code: "GB",
			}),
		).toEqual({
			street_name: "10 Downing Street",
			city_name: "London",
			state: "Greater London",
			postal_zone: "SW1A 2AA",
			country: "GB",
		});
	});

	it("falls back to the legacy structured seller columns", () => {
		// A workspace migrated before the new columns are filled still carries
		// its B1 structured address; the mapper is the one place that reconciles
		// them, with the generic column taking precedence.
		expect(
			mapStoredPostalAddress({
				address_street: "1 Workspace Way",
				address_lga: "Ikeja",
				address_state: "Lagos",
				country_code: "NG",
			}),
		).toEqual({
			street_name: "1 Workspace Way",
			lga: "Ikeja",
			state: "Lagos",
			country: "NG",
		});
	});

	it("prefers the generic column over the legacy one per field", () => {
		expect(
			mapStoredPostalAddress({
				street_name: "New Street",
				address_street: "Old Street",
				sub_region: "New LGA",
				address_lga: "Old LGA",
				region: "New State",
				address_state: "Old State",
			}),
		).toEqual({
			street_name: "New Street",
			lga: "New LGA",
			state: "New State",
		});
	});

	it("trims values and treats whitespace-only parts as absent", () => {
		expect(
			mapStoredPostalAddress({
				street_name: "  1 Test Road  ",
				city_name: "   ",
				country_code: "\tNG ",
			}),
		).toEqual({ street_name: "1 Test Road", country: "NG" });
	});

	it("returns undefined when every part is empty, never an empty object", () => {
		expect(mapStoredPostalAddress({})).toBeUndefined();
		expect(
			mapStoredPostalAddress({
				street_name: "",
				city_name: null,
				region: undefined,
				postal_zone: "  ",
			}),
		).toBeUndefined();
	});

	it("never parses the free-text printable address", () => {
		// `billing_address` / `address` are deliberately not part of the input
		// shape; even if a caller passes one, it is ignored rather than split.
		const result = mapStoredPostalAddress({
			billing_address: "2 Buyer Road, Victoria Island, Lagos",
		} as never);
		expect(result).toBeUndefined();
	});
});

describe("mapStoredProductIdentity", () => {
	it("renames every product column to its UBL line-item field", () => {
		expect(
			mapStoredProductIdentity({
				code: "SKU-001",
				hsn_code: "8471",
				category: "Electronics",
				unit_name: "pcs",
			}),
		).toEqual({
			sellers_item_identification: "SKU-001",
			hsn_code: "8471",
			product_category: "Electronics",
			price_unit: "pcs",
		});
	});

	it("falls back to the legacy sku for the seller item id", () => {
		expect(
			mapStoredProductIdentity({
				code: null,
				sku: "RET-001",
				unit_name: "hour",
			}),
		).toEqual({
			sellers_item_identification: "RET-001",
			price_unit: "hour",
		});
	});

	it("prefers code over sku and trims values", () => {
		expect(
			mapStoredProductIdentity({
				code: " NEW-1 ",
				sku: "OLD-1",
				hsn_code: "  ",
			}),
		).toEqual({ sellers_item_identification: "NEW-1" });
	});

	it("returns an empty object when nothing is classified", () => {
		expect(mapStoredProductIdentity({})).toEqual({});
	});
});
