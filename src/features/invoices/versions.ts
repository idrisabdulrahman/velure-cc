import { calculateInvoiceCompliance } from "#/features/compliance/calculate";
import type {
	InvoiceComplianceSnapshot,
	SellerTaxStatus,
	TaxTreatment,
} from "#/features/compliance/types";
import type {
	InvoiceLineItem,
	InvoiceRecord,
	InvoiceStatus,
	InvoiceTemplateSettings,
} from "./types";

/**
 * M3 — versioned corrections and the grace delete.
 *
 * Pure decisions only: this module never reads a client, sends a notification
 * or recomputes money with today's tax/rate. The server data layer and the SQL
 * RPCs own the persistence; these helpers are the one place the rules live so
 * the UI, the data layer and the tests agree.
 */

/**
 * The ONE grace-delete window. The author may change this value; the SQL
 * enforcement mirrors it in `app.invoice_grace_delete_window()`, and the
 * migration contract test fails if the two drift.
 */
export const INVOICE_GRACE_DELETE_WINDOW_MS = 24 * 60 * 60 * 1000;

export const GRACE_DELETE_CODE = {
	allowed: "INVOICE_DELETE_ALLOWED",
	notIssued: "INVOICE_DELETE_NOT_ISSUED",
	delivered: "INVOICE_DELETE_DELIVERED",
	hasPayments: "INVOICE_DELETE_HAS_PAYMENTS",
	hasHistory: "INVOICE_DELETE_HAS_HISTORY",
	windowExpired: "INVOICE_DELETE_WINDOW_EXPIRED",
	windowUnknown: "INVOICE_DELETE_WINDOW_UNKNOWN",
} as const;

export type GraceDeleteCode =
	(typeof GRACE_DELETE_CODE)[keyof typeof GRACE_DELETE_CODE];

export type GraceDeleteDecision = {
	allowed: boolean;
	code: GraceDeleteCode;
	message: string;
};

export type GraceDeleteInput = {
	/** The C2/C3 "issued" predicate (`isInvoiceIssued`). */
	issued: boolean;
	status: InvoiceStatus;
	/** Any `invoice_delivery_events` row (or a stamped delivered_at). */
	delivered: boolean;
	/** Any payment row / a non-zero payment_amount. */
	hasPayments: boolean;
	/** finalized_at ?? created_at, in epoch ms. */
	issuedAt: number | null;
	now: number;
	windowMs?: number;
};

/** One rule for every invoice hard-delete path. */
export function evaluateInvoiceGraceDelete(
	input: GraceDeleteInput,
): GraceDeleteDecision {
	const windowMs = input.windowMs ?? INVOICE_GRACE_DELETE_WINDOW_MS;

	if (!input.issued) {
		// Drafts and canceled invoices keep the existing removal path, but a
		// non-issued row with payments is still history and must not be erased.
		if (
			(input.status === "draft" || input.status === "canceled") &&
			!input.hasPayments
		) {
			return {
				allowed: true,
				code: GRACE_DELETE_CODE.allowed,
				message: "Draft or canceled invoice can be removed.",
			};
		}
		return {
			allowed: false,
			code: GRACE_DELETE_CODE.hasHistory,
			message: "This invoice carries history and cannot be hard deleted.",
		};
	}

	if (input.delivered) {
		return {
			allowed: false,
			code: GRACE_DELETE_CODE.delivered,
			message:
				"A delivered invoice cannot be deleted; cancel or correct it instead.",
		};
	}
	if (input.hasPayments) {
		return {
			allowed: false,
			code: GRACE_DELETE_CODE.hasPayments,
			message:
				"An invoice with payments cannot be deleted; cancel or correct it instead.",
		};
	}
	if (input.issuedAt === null || !Number.isFinite(input.issuedAt)) {
		return {
			allowed: false,
			code: GRACE_DELETE_CODE.windowUnknown,
			message:
				"The issue time of this invoice is unknown; cancel or correct it.",
		};
	}
	if (input.now - input.issuedAt > windowMs) {
		return {
			allowed: false,
			code: GRACE_DELETE_CODE.windowExpired,
			message:
				"The grace window to delete this invoice has passed; cancel or correct it.",
		};
	}
	return {
		allowed: true,
		code: GRACE_DELETE_CODE.allowed,
		message: "Never-delivered invoice is inside the grace window.",
	};
}

/** issuedAt used by the grace rule: finalized_at, else created_at. */
export function issuedAtForInvoice(invoice: {
	finalizedAt?: number;
	createdAt?: number;
}): number | null {
	if (Number.isFinite(invoice.finalizedAt)) return invoice.finalizedAt ?? null;
	if (Number.isFinite(invoice.createdAt)) return invoice.createdAt ?? null;
	return null;
}

// ---------------------------------------------------------------------------
// Correction patch (pure)
// ---------------------------------------------------------------------------

export type InvoiceCorrectionPatch = {
	customerName?: string;
	customerPoNumber?: string;
	issueDate?: string;
	dueDate?: string;
	paymentDetails?: string;
	paymentLink?: string;
	notes?: InvoiceRecord["notes"];
	internalNotes?: string;
	templateSettings?: InvoiceTemplateSettings;
	lineItems?: InvoiceLineItem[];
	/** Overrides merged over the STORED snapshot; never today's defaults. */
	compliance?: Partial<InvoiceComplianceSnapshot>;
};

/**
 * Build the corrected document from the stored one. The invoice number,
 * currency, document type, customer link and tenant are never taken from the
 * patch, so a correction cannot renumber or re-home an invoice.
 *
 * Money is only recomputed when the patch actually changes line items or the
 * compliance snapshot, and then only with the STORED tax settings
 * (`taxRate`, `taxTreatment`, `withholding`) — never today's rate.
 */
export function applyInvoiceCorrection(
	current: InvoiceRecord,
	patch: InvoiceCorrectionPatch,
): InvoiceRecord {
	const lineItems = patch.lineItems
		? patch.lineItems.map((line) => ({ ...line }))
		: current.lineItems;

	const compliance =
		patch.compliance || patch.lineItems
			? recomputeFromStoredCompliance(current, lineItems, patch.compliance)
			: current.compliance;

	return {
		...current,
		customerName:
			patch.customerName !== undefined
				? patch.customerName.trim()
				: current.customerName,
		customerPoNumber:
			patch.customerPoNumber !== undefined
				? patch.customerPoNumber.trim() || undefined
				: current.customerPoNumber,
		issueDate: patch.issueDate ?? current.issueDate,
		dueDate: patch.dueDate ?? current.dueDate,
		paymentDetails:
			patch.paymentDetails !== undefined
				? patch.paymentDetails
				: current.paymentDetails,
		paymentLink:
			patch.paymentLink !== undefined ? patch.paymentLink : current.paymentLink,
		notes: patch.notes !== undefined ? patch.notes : current.notes,
		internalNotes:
			patch.internalNotes !== undefined
				? patch.internalNotes
				: current.internalNotes,
		templateSettings: patch.templateSettings ?? current.templateSettings,
		lineItems,
		compliance,
	};
}

function recomputeFromStoredCompliance(
	current: InvoiceRecord,
	lineItems: InvoiceLineItem[],
	override: Partial<InvoiceComplianceSnapshot> | undefined,
): InvoiceComplianceSnapshot | undefined {
	const stored = current.compliance;
	if (!stored) return undefined;

	const merged = {
		...stored,
		...override,
		seller: { ...stored.seller, ...override?.seller },
		buyer: { ...stored.buyer, ...override?.buyer },
		withholding: { ...stored.withholding, ...override?.withholding },
	};

	return calculateInvoiceCompliance({
		seller: merged.seller,
		buyer: merged.buyer,
		sellerTaxStatus: merged.sellerTaxStatus as SellerTaxStatus | undefined,
		placeOfSupply: merged.placeOfSupply,
		currency: current.currency,
		taxTreatment: merged.taxTreatment as TaxTreatment | undefined,
		// The stored rate and treatment are the authority for a historical
		// document; `calculateInvoiceCompliance` only falls back to today's
		// defaults when these are absent.
		taxRate: merged.taxRate,
		taxLabel: merged.taxLabel,
		taxRuleSetVersion: merged.taxRuleSetVersion,
		withholding: merged.withholding,
		withholdingTaxPreset: merged.withholdingTaxPreset,
		discount: current.templateSettings?.includeDiscount
			? (current.templateSettings.discount ?? 0)
			: 0,
		discountMode: current.templateSettings?.discountMode,
		lineItems,
	});
}

// ---------------------------------------------------------------------------
// Snapshots + the public marker
// ---------------------------------------------------------------------------

/** A detached copy so later edits can never mutate a saved version. */
export function snapshotInvoiceDocument(invoice: InvoiceRecord): InvoiceRecord {
	return JSON.parse(JSON.stringify(invoice)) as InvoiceRecord;
}

export type PublicInvoiceVersion = {
	version: number;
	correctedAt?: number;
};

/**
 * The only version information the public link exposes: the CURRENT version
 * number and its corrected-at date. Superseded versions stay workspace-only.
 */
export function publicInvoiceVersion(invoice: {
	version?: number;
	correctedAt?: number;
}): PublicInvoiceVersion {
	const candidate = Number(invoice.version);
	const version = Number.isInteger(candidate) && candidate >= 1 ? candidate : 1;
	return {
		version,
		correctedAt:
			Number.isFinite(invoice.correctedAt) && (invoice.correctedAt ?? 0) > 0
				? invoice.correctedAt
				: undefined,
	};
}

export function publicVersionLabel(invoice: {
	version?: number;
	correctedAt?: number;
}): string {
	return `Version ${publicInvoiceVersion(invoice).version}`;
}
