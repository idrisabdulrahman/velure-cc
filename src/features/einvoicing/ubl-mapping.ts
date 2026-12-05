/**
 * G1 — pure mappers from Invoicly's stored, jurisdiction-neutral core fields to
 * the UBL field names a provider adapter (NRS/MBS, or Peppol/EN 16931
 * generally) needs.
 *
 * The core stays neutral: a party is stored as optional parts
 * (`street_name`, `city_name`, `region`, `sub_region`, `postal_zone`,
 * `country_code`) and a product carries optional `code` / `hsn_code` /
 * `category` / `unit_name`. These functions only rename and trim; they never
 * parse the printable free-text address, never invent a field and never touch
 * money. A later NRS adapter maps the returned shape into UBL 2.1; a Peppol
 * adapter maps the same core differently.
 *
 * Pure and framework-free so the rename rules can be unit-tested without a
 * database.
 */

export type StoredPartyAddress = {
	street_name?: string | null;
	city_name?: string | null;
	region?: string | null;
	sub_region?: string | null;
	postal_zone?: string | null;
	country_code?: string | null;
	/**
	 * Legacy supplier-profile columns on `workspaces` (migration
	 * 20261016000001). The generic columns take precedence; these are the
	 * read-time fallback so a seller's already-structured street/LGA/state is
	 * available without duplicating it into the new columns.
	 */
	address_street?: string | null;
	address_lga?: string | null;
	address_state?: string | null;
};

/** The structured postal address UBL wants. Absent parts are omitted. */
export type UblPostalAddress = {
	street_name?: string;
	city_name?: string;
	lga?: string;
	state?: string;
	postal_zone?: string;
	country?: string;
};

export type StoredProductIdentity = {
	code?: string | null;
	hsn_code?: string | null;
	category?: string | null;
	unit_name?: string | null;
	/** Legacy catalog column on `products`; `code` takes precedence. */
	sku?: string | null;
};

/** The line-item identity fields UBL wants. Absent fields are omitted. */
export type UblLineItemIdentity = {
	sellers_item_identification?: string;
	hsn_code?: string;
	product_category?: string;
	price_unit?: string;
};

function text(value: string | null | undefined): string | undefined {
	const trimmed = value?.trim();
	return trimmed ? trimmed : undefined;
}

/**
 * `sub_region` (an optional sub-national level, e.g. a Nigerian LGA) maps to
 * the UBL `lga`, and `region` (state/province) maps to `state`; the adapter
 * names stay UBL's, the core names stay neutral.
 *
 * Returns `undefined` when every part is empty so a party with no address never
 * emits an empty object.
 */
export function mapStoredPostalAddress(
	input: StoredPartyAddress,
): UblPostalAddress | undefined {
	const streetName = text(input.street_name) ?? text(input.address_street);
	const cityName = text(input.city_name);
	const lga = text(input.sub_region) ?? text(input.address_lga);
	const state = text(input.region) ?? text(input.address_state);
	const postalZone = text(input.postal_zone);
	const country = text(input.country_code);

	if (!streetName && !cityName && !lga && !state && !postalZone && !country) {
		return undefined;
	}

	return {
		...(streetName ? { street_name: streetName } : {}),
		...(cityName ? { city_name: cityName } : {}),
		...(lga ? { lga } : {}),
		...(state ? { state } : {}),
		...(postalZone ? { postal_zone: postalZone } : {}),
		...(country ? { country } : {}),
	};
}

/**
 * Maps a stored product to the UBL line-item identity. `code` is the seller's
 * item id (with the legacy `sku` as a read-time fallback), `hsn_code` is the
 * HS classification, `category` maps to `product_category` and `unit_name` is
 * the unit of measure (`price_unit`). Always returns an object; absent fields
 * are simply omitted.
 */
export function mapStoredProductIdentity(
	input: StoredProductIdentity,
): UblLineItemIdentity {
	const sellersItemIdentification = text(input.code) ?? text(input.sku);
	const hsnCode = text(input.hsn_code);
	const productCategory = text(input.category);
	const priceUnit = text(input.unit_name);

	return {
		...(sellersItemIdentification
			? { sellers_item_identification: sellersItemIdentification }
			: {}),
		...(hsnCode ? { hsn_code: hsnCode } : {}),
		...(productCategory ? { product_category: productCategory } : {}),
		...(priceUnit ? { price_unit: priceUnit } : {}),
	};
}
