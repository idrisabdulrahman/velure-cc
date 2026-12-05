import type { VatCategory } from "#/features/invoices/types";
import { buildProductIntelligence } from "./product-intelligence";
import { resolveActiveWorkspaceId, type Supabase } from "./workspaces";

export type { Supabase } from "./workspaces";

/**
 * A10 — products domain, ported to Supabase.
 *
 * RLS-pure: every function takes a USER-scoped Supabase client (the one
 * holding the OIDC-minted JWT). Reads are scoped to the user's ACTIVE
 * workspace (matching the Convex session scope); RLS additionally guarantees
 * a cross-workspace read returns zero rows — never a leak.
 *
 * Port of: convex/products.ts (list, getById, search, create, update,
 * archive, duplicate). Return shapes match the Convex surface so call sites
 * compile unchanged until each domain is cut over. The analytics /
 * intelligence / suggestions functions depend on the invoices domain and
 * are ported with it.
 */

export type ProductType = "product" | "service";

const VAT_CATEGORIES: VatCategory[] = ["standard", "zero_rated", "exempt"];

export type ProductRecord = {
	id: string;
	workspaceId: string;
	type: ProductType;
	name: string;
	description: string | null;
	sku: string | null;
	/** G1 product identification (all optional, jurisdiction-neutral). */
	code: string | null;
	hsnCode: string | null;
	category: string | null;
	unitName: string | null;
	defaultUnitPrice: number;
	defaultTaxId: string | null;
	defaultVatCategory: VatCategory | null;
	defaultClassificationCode: string | null;
	isActive: boolean;
	createdAt: string;
	updatedAt: string;
};

export type ProductInput = {
	type: ProductType;
	name: string;
	description?: string;
	sku?: string;
	/**
	 * G1 product identification. All optional and never required to save a
	 * product; omitted fields are stored NULL.
	 */
	code?: string;
	hsnCode?: string;
	category?: string;
	unitName?: string;
	defaultUnitPrice: number;
	defaultTaxId?: string;
	defaultVatCategory?: VatCategory;
	defaultClassificationCode?: string;
	isActive: boolean;
};

const normalize = (value?: string) => {
	const trimmed = value?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : null;
};

function assertValidProductPayload(args: {
	name: string;
	defaultUnitPrice: number;
	defaultVatCategory?: string;
}) {
	if (args.name.trim().length < 1) {
		throw new Error("Product name is required.");
	}
	if (args.defaultUnitPrice < 0) {
		throw new Error("Unit price must be non-negative.");
	}
	if (
		args.defaultVatCategory &&
		!VAT_CATEGORIES.includes(args.defaultVatCategory as VatCategory)
	) {
		throw new Error("Choose a valid VAT category.");
	}
}

/** Port of convex/products.ts `list`. */
export async function listProducts(
	client: Supabase,
	userId: string,
	args: {
		q?: string;
		type?: "all" | ProductType;
		status?: "all" | "active" | "archived";
	} = {},
): Promise<ProductRecord[]> {
	const workspaceId = await resolveActiveWorkspaceId(client, userId);
	if (!workspaceId) return [];

	const { data, error } = await client
		.from("products")
		.select(
			"id, workspace_id, type, name, description, sku, code, hsn_code, category, unit_name, default_unit_price, default_tax_id, default_vat_category, default_classification_code, is_active, created_at, updated_at, deleted_at",
		)
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false });
	if (error) throw error;

	let products = (data ?? []).filter((p) => p.deleted_at === null);

	if (args.type && args.type !== "all") {
		products = products.filter((p) => p.type === args.type);
	}
	if (args.status && args.status !== "all") {
		const isActive = args.status === "active";
		products = products.filter((p) => p.is_active === isActive);
	}

	const queryText = (args.q ?? "").toLowerCase().trim();
	if (queryText.length > 0) {
		products = products.filter((p) => p.name.toLowerCase().includes(queryText));
	}

	return products.map((p) => ({
		id: p.id,
		workspaceId: p.workspace_id,
		type: p.type as ProductType,
		name: p.name,
		description: p.description,
		sku: p.sku,
		code: p.code,
		hsnCode: p.hsn_code,
		category: p.category,
		unitName: p.unit_name,
		defaultUnitPrice: Number(p.default_unit_price),
		defaultTaxId: p.default_tax_id,
		defaultVatCategory: p.default_vat_category as VatCategory | null,
		defaultClassificationCode: p.default_classification_code,
		isActive: p.is_active,
		createdAt: p.created_at,
		updatedAt: p.updated_at,
	}));
}

/** Port of convex/products.ts `getById`. */
export async function getProductById(
	client: Supabase,
	userId: string,
	id: string,
): Promise<ProductRecord | null> {
	const workspaceId = await resolveActiveWorkspaceId(client, userId);
	if (!workspaceId) return null;

	const { data, error } = await client
		.from("products")
		.select(
			"id, workspace_id, type, name, description, sku, code, hsn_code, category, unit_name, default_unit_price, default_tax_id, default_vat_category, default_classification_code, is_active, created_at, updated_at, deleted_at",
		)
		.eq("id", id)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (error) throw error;
	if (!data || data.deleted_at !== null) return null;

	return {
		id: data.id,
		workspaceId: data.workspace_id,
		type: data.type as ProductType,
		name: data.name,
		description: data.description,
		sku: data.sku,
		code: data.code,
		hsnCode: data.hsn_code,
		category: data.category,
		unitName: data.unit_name,
		defaultUnitPrice: Number(data.default_unit_price),
		defaultTaxId: data.default_tax_id,
		defaultVatCategory: data.default_vat_category as VatCategory | null,
		defaultClassificationCode: data.default_classification_code,
		isActive: data.is_active,
		createdAt: data.created_at,
		updatedAt: data.updated_at,
	};
}

/** Port of convex/products.ts `search` (top 10 active matches by name/sku). */
export async function searchProducts(
	client: Supabase,
	userId: string,
	q: string,
	signal?: AbortSignal,
): Promise<
	Array<{
		id: string;
		name: string;
		sku: string | null;
		defaultUnitPrice: number;
		unitName: string | null;
		defaultVatCategory: VatCategory | null;
		defaultClassificationCode: string | null;
		type: ProductType;
	}>
> {
	const workspaceId = await resolveActiveWorkspaceId(client, userId);
	if (!workspaceId) return [];

	const queryText = q.toLowerCase().trim();
	if (queryText.length === 0) return [];

	const query = client
		.from("products")
		.select(
			"id, name, sku, default_unit_price, unit_name, type, default_vat_category, default_classification_code, is_active, deleted_at",
		)
		.eq("workspace_id", workspaceId);
	const { data, error } = await (signal ? query.abortSignal(signal) : query);
	if (error) throw error;

	const matches = (data ?? [])
		.filter(
			(p) =>
				p.deleted_at === null &&
				p.is_active &&
				(p.name.toLowerCase().includes(queryText) ||
					p.sku?.toLowerCase().includes(queryText)),
		)
		.sort((a, b) => a.name.localeCompare(b.name))
		.slice(0, 10);

	return matches.map((p) => ({
		id: p.id,
		name: p.name,
		sku: p.sku,
		defaultUnitPrice: Number(p.default_unit_price),
		unitName: p.unit_name,
		defaultVatCategory: p.default_vat_category as VatCategory | null,
		defaultClassificationCode: p.default_classification_code,
		type: p.type as ProductType,
	}));
}

type AnalyticsLineItem = {
	name: string;
	quantity: number;
	price: number;
	productId?: string;
};

/** RLS-scoped port of convex/products.ts `getAnalytics`. */
export async function getProductAnalytics(client: Supabase, userId: string) {
	const workspaceId = await resolveActiveWorkspaceId(client, userId);
	if (!workspaceId) return [];

	const [products, invoicesResult] = await Promise.all([
		listProducts(client, userId),
		client
			.from("invoices")
			.select(
				"id, invoice_number, customer_name, currency, issue_date, status, canceled_at, line_items",
			)
			.eq("workspace_id", workspaceId),
	]);
	if (invoicesResult.error) throw invoicesResult.error;

	return buildProductIntelligence({
		products: products.map((product) => ({
			id: product.id,
			type: product.type,
			name: product.name,
			sku: product.sku ?? undefined,
			unitName: product.unitName ?? undefined,
			defaultUnitPrice: product.defaultUnitPrice,
			isActive: product.isActive,
		})),
		invoices: (invoicesResult.data ?? []).map((invoice) => ({
			id: invoice.id,
			invoiceNumber: invoice.invoice_number,
			customerName: invoice.customer_name,
			currency: invoice.currency,
			issueDate: invoice.issue_date,
			status: invoice.status,
			canceledAt: invoice.canceled_at
				? new Date(invoice.canceled_at).getTime()
				: undefined,
			lineItems: (invoice.line_items ?? []) as AnalyticsLineItem[],
		})),
	}).products;
}

/** Port of convex/products.ts `create`. Returns the new product's id. */
export async function createProduct(
	client: Supabase,
	userId: string,
	args: ProductInput,
): Promise<string> {
	const workspaceId = await resolveActiveWorkspaceId(client, userId);
	if (!workspaceId) throw new Error("No active workspace.");

	assertValidProductPayload(args);

	const { data, error } = await client
		.from("products")
		.insert({
			workspace_id: workspaceId,
			type: args.type,
			name: args.name.trim(),
			description: normalize(args.description),
			sku: normalize(args.sku),
			code: normalize(args.code) ?? null,
			hsn_code: normalize(args.hsnCode) ?? null,
			category: normalize(args.category) ?? null,
			unit_name: normalize(args.unitName),
			default_unit_price: args.defaultUnitPrice,
			default_tax_id: normalize(args.defaultTaxId),
			default_vat_category: args.defaultVatCategory ?? null,
			default_classification_code: normalize(args.defaultClassificationCode),
			is_active: args.isActive,
		})
		.select("id")
		.single();
	if (error) throw error;
	return data.id;
}

/** Port of convex/products.ts `update`. Returns the product id. */
export async function updateProduct(
	client: Supabase,
	userId: string,
	id: string,
	args: ProductInput,
): Promise<string> {
	const workspaceId = await resolveActiveWorkspaceId(client, userId);
	if (!workspaceId) throw new Error("No active workspace.");

	assertValidProductPayload(args);

	const { error } = await client
		.from("products")
		.update({
			type: args.type,
			name: args.name.trim(),
			description: normalize(args.description),
			sku: normalize(args.sku),
			code: normalize(args.code) ?? null,
			hsn_code: normalize(args.hsnCode) ?? null,
			category: normalize(args.category) ?? null,
			unit_name: normalize(args.unitName),
			default_unit_price: args.defaultUnitPrice,
			default_tax_id: normalize(args.defaultTaxId),
			default_vat_category: args.defaultVatCategory ?? null,
			default_classification_code: normalize(args.defaultClassificationCode),
			is_active: args.isActive,
			updated_at: new Date().toISOString(),
		})
		.eq("id", id)
		.eq("workspace_id", workspaceId)
		.is("deleted_at", null);
	if (error) throw error;
	return id;
}

/** Port of convex/products.ts `archive` (soft delete). Returns the product id. */
export async function archiveProduct(
	client: Supabase,
	userId: string,
	id: string,
): Promise<string> {
	const workspaceId = await resolveActiveWorkspaceId(client, userId);
	if (!workspaceId) throw new Error("No active workspace.");

	const { error } = await client
		.from("products")
		.update({
			is_active: false,
			deleted_at: new Date().toISOString(),
			updated_at: new Date().toISOString(),
		})
		.eq("id", id)
		.eq("workspace_id", workspaceId)
		.is("deleted_at", null);
	if (error) throw error;
	return id;
}

/** Port of convex/products.ts `duplicate`. Returns the new copy's id. */
export async function duplicateProduct(
	client: Supabase,
	userId: string,
	id: string,
): Promise<string> {
	const workspaceId = await resolveActiveWorkspaceId(client, userId);
	if (!workspaceId) throw new Error("No active workspace.");

	const { data: source, error: readError } = await client
		.from("products")
		.select(
			"type, name, description, sku, code, hsn_code, category, unit_name, default_unit_price, default_tax_id, default_vat_category, default_classification_code, is_active",
		)
		.eq("id", id)
		.eq("workspace_id", workspaceId)
		.is("deleted_at", null)
		.maybeSingle();
	if (readError) throw readError;
	if (!source) throw new Error("Product not found.");

	const { data, error } = await client
		.from("products")
		.insert({
			workspace_id: workspaceId,
			type: source.type,
			name: `${source.name} (Copy)`,
			description: source.description,
			sku: source.sku,
			code: source.code,
			hsn_code: source.hsn_code,
			category: source.category,
			unit_name: source.unit_name,
			default_unit_price: Number(source.default_unit_price),
			default_tax_id: source.default_tax_id,
			default_vat_category: source.default_vat_category,
			default_classification_code: source.default_classification_code,
			is_active: source.is_active,
		})
		.select("id")
		.single();
	if (error) throw error;
	return data.id;
}
