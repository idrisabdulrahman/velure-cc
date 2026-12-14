import {
	closestCenter,
	DndContext,
	type DragEndEvent,
	PointerSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	arrayMove,
	SortableContext,
	useSortable,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQuery } from "@tanstack/react-query";
import {
	ArrowDownToLine,
	CalendarClock,
	CheckCircle2,
	Copy,
	ExternalLink,
	FileText,
	GripVertical,
	Plus,
	Send,
	Share2,
	X,
} from "lucide-react";
import {
	cloneElement,
	isValidElement,
	type ReactElement,
	type ReactNode,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { FaTelegram, FaWhatsapp } from "react-icons/fa6";
import { DatePicker } from "#/components/navigation/DatePicker";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "#/components/ui/sheet";
import { Spinner } from "#/components/ui/spinner";
import { toast } from "#/components/ui/use-toast";
import { calculateInvoiceCompliance } from "#/features/compliance/calculate";
import {
	defaultTaxTreatmentForSellerTaxStatus,
	defaultWithholdingSelection,
	legacyWithholdingSelectionFromPreset,
	NIGERIA_FOREIGN_CURRENCY_WARNING,
	NIGERIA_TAX_RULE_SET_VERSION,
	SELLER_TAX_STATUS_OPTIONS,
	WITHHOLDING_CATEGORY_OPTIONS,
	WITHHOLDING_ENTITY_TYPE_OPTIONS,
	WITHHOLDING_RESIDENCY_OPTIONS,
} from "#/features/compliance/nigeria";
import {
	netPayableFromCompliance,
	PERSISTABLE_WARNING_CODES,
} from "#/features/compliance/persist";
import {
	JURISDICTION_OPTIONS,
	type JurisdictionCode,
	type SellerTaxStatus,
	TAX_TREATMENT_OPTIONS,
	type TaxTreatment,
	type WithholdingCategory,
	type WithholdingRecipientEntityType,
	type WithholdingRecipientResidency,
} from "#/features/compliance/types";
import { isEInvoicingEnabled } from "#/features/einvoicing/flag";
import { EInvoicingOnly } from "#/features/einvoicing/live-safe";
import type { MockScenario } from "#/features/einvoicing/provider-adapter";
import { invoiceTotal } from "#/features/invoices/calculate";
import { CorrectInvoiceDialog } from "#/features/invoices/components/correct-invoice-dialog";
import { DeliveryUpgradeNotice } from "#/features/invoices/components/delivery-upgrade-notice";
import { NotesEditor } from "#/features/invoices/components/editor/notes-editor";
import { GraceDeleteInvoiceControl } from "#/features/invoices/components/grace-delete-invoice-control";
import { InvoiceVersionHistory } from "#/features/invoices/components/invoice-version-history";
import { PaymentClaimsSection } from "#/features/invoices/components/payment-claims-section";
import { SUPPORTED_INVOICE_CURRENCIES } from "#/features/invoices/currency";
import { formatInvoiceDate, formatMoney } from "#/features/invoices/format";
import { toEditorDoc } from "#/features/invoices/invoice-document-adapter";
import { buildInvoiceShareLinks } from "#/features/invoices/share-links";
import type { InvoiceLineItem, InvoiceRecord } from "#/features/invoices/types";
import { INVOICE_DOCUMENT_TYPE_LABELS } from "#/features/invoices/types";
import { useUnifiedAuth } from "#/lib/auth-hook";
import type { EditorDoc } from "#/lib/invoice-document/types";
import { useSupabaseSession } from "#/lib/supabase-session";
import { useWorkspaceDeliveryCapability } from "#/lib/use-delivery-capability";
import { isInvoiceIssued } from "#/server/data/invoice-numbering";
import { cancelSchedule, reschedule } from "#/server/data/invoices";
import { getInvoiceWorkspaceSettings } from "#/server/data/workspaces";

type Props = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	invoice: InvoiceRecord | null | undefined;
	onSave: (invoice: InvoiceRecord) => Promise<void> | void;
	onStatusChange?: (
		id: string,
		status: InvoiceRecord["status"],
		details?: { paidAt?: number; paymentReference?: string },
	) => Promise<void> | void;
	onRecordPayment?: (
		id: string,
		amount: number,
		reference?: string,
	) => Promise<void> | void;
	/**
	 * A draft is edited in the full composer, not inline here. The sheet hands
	 * the row id back so the list can close the sheet and open the composer.
	 */
	onEditDraft?: (invoiceId: string) => void;
};

type SubmissionGuidanceResponse = {
	ok: boolean;
	status?: string;
	rejectionGuidance?: { code: string; fix: string } | null;
	error?: string;
};

const AUTOSAVE_DEBOUNCE_MS = 1600;

/**
 * M4: the currency picker reads the one shared currency list. There is no
 * in-app conversion table any more — switching currency never rewrites a line
 * price, and the live NGN rate is captured server-side at issue.
 */
const CURRENCY_OPTIONS = SUPPORTED_INVOICE_CURRENCIES;

function formatDate(value: string) {
	return formatInvoiceDate(value, "ng");
}

// Thin adapter: maps an invoice record onto the shared, pure link builder.
// Link formatting/encoding lives only in `buildInvoiceShareLinks`.
function invoiceShareLinks(invoice: InvoiceRecord) {
	const origin = typeof window !== "undefined" ? window.location.origin : "";
	return buildInvoiceShareLinks({
		token: invoice.token,
		origin,
		invoiceNumber: invoice.invoiceNumber,
		customerName: invoice.customerName,
		documentType: invoice.documentType,
		amountLabel: formatMoney(invoice.total, invoice.currency),
	});
}

async function readSendEmailPayload(response: Response) {
	const body = await response.text();
	if (!body) return {};

	try {
		return JSON.parse(body) as { ok?: boolean; error?: string };
	} catch {
		const message = body
			.replace(/<[^>]*>/g, " ")
			.replace(/\s+/g, " ")
			.trim()
			.slice(0, 240);
		return { error: message || undefined };
	}
}

function serializeInvoiceDraft(invoice: InvoiceRecord) {
	return JSON.stringify({
		id: invoice.id,
		token: invoice.token,
		documentType: invoice.documentType,
		correctsInvoiceId: invoice.correctsInvoiceId,
		convertedToInvoiceId: invoice.convertedToInvoiceId,
		shipmentDetails: invoice.shipmentDetails,
		depositRequest: invoice.depositRequest,
		invoiceNumber: invoice.invoiceNumber,
		customerName: invoice.customerName,
		customerPoNumber: invoice.customerPoNumber,
		logoUrl: invoice.logoUrl,
		currency: invoice.currency,
		type: invoice.type,
		invoiceSize: invoice.invoiceSize,
		dateFormat: invoice.dateFormat,
		paymentTermsDays: invoice.paymentTermsDays,
		template: invoice.template,
		issueDate: invoice.issueDate,
		dueDate: invoice.dueDate,
		status: invoice.status,
		paymentDetails: invoice.paymentDetails,
		paidAt: invoice.paidAt,
		paymentReference: invoice.paymentReference,
		notes: invoice.notes,
		lineItems: invoice.lineItems,
		compliance: invoice.compliance,
	});
}

function withPersistableCompliance(invoice: InvoiceRecord): InvoiceRecord {
	const withoutManualPaymentLink: InvoiceRecord = {
		...invoice,
		paymentLink: undefined,
		paymentProvider:
			invoice.paymentProvider === "manual"
				? undefined
				: invoice.paymentProvider,
	};
	if (!invoice.compliance) return withoutManualPaymentLink;
	const {
		netPayable: _netPayable,
		sellerTaxStatus: _sellerTaxStatus,
		...persistableCompliance
	} = invoice.compliance;
	return {
		...withoutManualPaymentLink,
		compliance: {
			...persistableCompliance,
			warnings: invoice.compliance.warnings.filter((warning) =>
				PERSISTABLE_WARNING_CODES.has(warning),
			),
		} as InvoiceRecord["compliance"],
	};
}

function withDerivedCompliance(invoice: InvoiceRecord): InvoiceRecord {
	const existingCompliance = invoice.compliance;
	const seller = {
		...existingCompliance?.seller,
		legalName:
			existingCompliance?.seller?.legalName ||
			existingCompliance?.seller?.tradingName ||
			"Invoicly Workspace",
		tradingName:
			existingCompliance?.seller?.tradingName ??
			existingCompliance?.seller?.legalName ??
			"Invoicly Workspace",
		countryCode: (existingCompliance?.seller?.countryCode ??
			"NG") as JurisdictionCode,
	};
	const buyer = {
		...existingCompliance?.buyer,
		legalName:
			existingCompliance?.buyer?.legalName || invoice.customerName || "Client",
		countryCode: (existingCompliance?.buyer?.countryCode ??
			"NG") as JurisdictionCode,
	};
	const withholding =
		existingCompliance?.withholding ??
		(existingCompliance?.withholdingTaxPreset
			? legacyWithholdingSelectionFromPreset(
					existingCompliance.withholdingTaxPreset,
				)
			: defaultWithholdingSelection());
	const compliance = calculateInvoiceCompliance({
		seller,
		buyer,
		sellerTaxStatus: (existingCompliance?.sellerTaxStatus ??
			"vat_registered") as SellerTaxStatus,
		placeOfSupply: (existingCompliance?.placeOfSupply ??
			buyer.countryCode ??
			"NG") as JurisdictionCode,
		currency: invoice.currency,
		taxRuleSetVersion:
			existingCompliance?.taxRuleSetVersion ?? NIGERIA_TAX_RULE_SET_VERSION,
		taxTreatment: (existingCompliance?.taxTreatment ??
			defaultTaxTreatmentForSellerTaxStatus(
				(existingCompliance?.sellerTaxStatus ??
					"vat_registered") as SellerTaxStatus,
			)) as TaxTreatment,
		taxRate: existingCompliance?.taxRate,
		taxLabel: existingCompliance?.taxLabel,
		withholding,
		withholdingTaxPreset: existingCompliance?.withholdingTaxPreset,
		lineItems: invoice.lineItems,
	});

	return {
		...invoice,
		compliance: {
			...compliance,
			seller,
			buyer,
		},
	};
}

function NumberStepperInput({
	value,
	disabled,
	min,
	step,
	onChange,
	label = "value",
}: {
	value: number;
	disabled: boolean;
	min: number;
	step: number;
	onChange: (value: number) => void;
	label?: string;
}) {
	const apply = (next: number) => {
		const rounded = step < 1 ? Math.round(next * 100) / 100 : Math.round(next);
		onChange(Math.max(min, rounded));
	};

	return (
		<div className="flex h-10 items-center overflow-hidden rounded-md border border-rule bg-paper-2">
			<button
				type="button"
				disabled={disabled}
				onClick={() => apply(value - step)}
				className="inline-flex h-full w-10 items-center justify-center border-r border-rule text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
				aria-label={`Decrease ${label}`}
			>
				-
			</button>
			<input
				disabled={disabled}
				type="number"
				min={min}
				step={step}
				value={value}
				aria-label={label}
				onFocus={(event) => event.currentTarget.select()}
				onChange={(event) => apply(Number(event.target.value) || min)}
				className="h-full w-full border-0 bg-transparent px-3 text-center text-sm text-ink [appearance:textfield] outline-none [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
			/>
			<button
				type="button"
				disabled={disabled}
				onClick={() => apply(value + step)}
				className="inline-flex h-full w-10 items-center justify-center border-l border-rule text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
				aria-label={`Increase ${label}`}
			>
				+
			</button>
		</div>
	);
}

function Section({
	title,
	subtitle,
	children,
}: {
	title: string;
	subtitle?: string;
	children: ReactNode;
}) {
	return (
		<section className="ui-panel rounded-lg border border-rule bg-paper-2">
			<div className="border-b border-rule px-5 py-4">
				<h3 className="text-sm font-medium text-ink">{title}</h3>
				{subtitle ? (
					<p className="mt-1 text-sm text-ink-2">{subtitle}</p>
				) : null}
			</div>
			<div className="px-5 py-5">{children}</div>
		</section>
	);
}

function Field({
	label,
	children,
	htmlFor,
}: {
	label: string;
	children: ReactNode;
	htmlFor?: string;
}) {
	// Associate the visible label with its control. When the control is a single
	// element and the caller did not supply an id, inject a generated one so the
	// label does not point at nothing (the previous `FieldLabel` div gave screen
	// readers no programmatic association at all).
	const generatedId = useId();
	const controlId = htmlFor ?? generatedId;
	const control =
		htmlFor || !isValidElement(children)
			? children
			: cloneElement(children as ReactElement<{ id?: string }>, {
					id: controlId,
				});

	return (
		<div>
			<label
				htmlFor={controlId}
				className="mb-2 block text-xs font-medium text-ink-2"
			>
				{label}
			</label>
			{control}
		</div>
	);
}

function CompactMetric({ label, value }: { label: string; value: string }) {
	return (
		<div className="rounded-md border border-rule bg-paper px-3 py-3">
			<div className="text-xs text-ink-3">{label}</div>
			<div className="mt-2 text-base font-medium text-ink">{value}</div>
		</div>
	);
}

/**
 * DRAFT read-only presentation. A draft is now edited in the full composer, so
 * the details sheet only reads the document back: the same values the old
 * inline editor held, rendered as a description list with no inputs, selects,
 * drag handles, or add/remove controls.
 */
function ReadOnlyField({ label, value }: { label: string; value: ReactNode }) {
	const display =
		value === null || value === undefined || value === "" ? "—" : value;
	return (
		<div className="min-w-0">
			<dt className="text-xs font-medium text-ink-2">{label}</dt>
			<dd className="mt-1 break-words text-sm text-ink">{display}</dd>
		</div>
	);
}

function optionLabel<T extends string>(
	options: ReadonlyArray<{ value: T; label: string }>,
	value: T | null | undefined,
): string {
	return (
		options.find((option) => option.value === value)?.label ?? value ?? "—"
	);
}

function editorDocToPlainText(notes: InvoiceRecord["notes"]): string {
	if (!notes) return "";
	if (typeof notes === "string") return notes.trim();
	return notes.content
		.map((node) =>
			(node.content ?? []).map((inline) => inline.text ?? "").join(""),
		)
		.filter((line) => line.trim().length > 0)
		.join("\n")
		.trim();
}

/**
 * The three document sections ("Invoice details", "Nigeria compliance", "Line
 * items") rendered read-only for a draft. Shared by nothing else: the issued
 * path keeps its editable form below.
 */
function DraftDocumentSummary({ draft }: { draft: InvoiceRecord }) {
	const compliance = draft.compliance;
	const currency = draft.currency.trim().toUpperCase();
	const sellerTaxStatus =
		compliance?.sellerTaxStatus ?? ("vat_registered" as SellerTaxStatus);
	const taxTreatment = compliance?.taxTreatment ?? ("none" as TaxTreatment);
	const withholdingCategory = compliance?.withholding?.category ?? "none";

	return (
		<>
			<Section
				title="Invoice details"
				subtitle="Core billing information and dates."
			>
				<div className="mb-5 grid gap-3 @sm:grid-cols-2 @2xl:grid-cols-4">
					<CompactMetric
						label="Issue date"
						value={formatDate(draft.issueDate)}
					/>
					<CompactMetric label="Due date" value={formatDate(draft.dueDate)} />
					<CompactMetric label="Status" value={draft.status.toUpperCase()} />
					<CompactMetric
						label="Total"
						value={formatMoney(invoiceTotal(draft), draft.currency)}
					/>
				</div>

				<dl className="grid min-w-0 gap-4 @sm:grid-cols-2">
					<ReadOnlyField label="Invoice number" value={draft.invoiceNumber} />
					<ReadOnlyField
						label="Customer name"
						value={draft.customerName || "Unassigned"}
					/>
					<ReadOnlyField
						label="Customer PO number"
						value={draft.customerPoNumber || "—"}
					/>
					<ReadOnlyField label="Currency" value={currency} />
					<ReadOnlyField label="Template" value={draft.template} />
				</dl>

				{currency !== "NGN" ? (
					<p className="mt-3 text-xs text-ink-3">
						{draft.exchangeRate
							? `NGN rate captured at issue: ${formatMoney(
									draft.exchangeRate,
									"NGN",
								)} per 1 ${currency}${
									draft.exchangeRateSource
										? ` · ${draft.exchangeRateSource}`
										: ""
								}${
									draft.exchangeRateCapturedAt
										? ` · ${new Date(
												draft.exchangeRateCapturedAt,
											).toLocaleDateString("en-NG")}`
										: ""
								}`
							: "The live NGN rate is captured when this invoice is issued. NGN figures are for reporting and tax only."}
					</p>
				) : null}
			</Section>

			<Section
				title="Nigeria compliance"
				subtitle="TIN, VAT, WHT, and settlement guidance for this invoice."
			>
				<dl className="grid gap-4 @sm:grid-cols-2">
					<ReadOnlyField
						label="Seller TIN"
						value={compliance?.seller?.taxId || "Not provided"}
					/>
					<ReadOnlyField
						label="CAC RC Number"
						value={compliance?.seller?.rcNumber || "Not provided"}
					/>
					<ReadOnlyField
						label="Buyer TIN"
						value={compliance?.buyer?.taxId || "Not provided"}
					/>
					<ReadOnlyField
						label="Buyer email for reminders"
						value={compliance?.buyer?.email || "Not provided"}
					/>
					<ReadOnlyField
						label="Seller country"
						value={optionLabel(
							JURISDICTION_OPTIONS,
							compliance?.seller?.countryCode,
						)}
					/>
					<ReadOnlyField
						label="Buyer country"
						value={optionLabel(
							JURISDICTION_OPTIONS,
							compliance?.buyer?.countryCode,
						)}
					/>
					<ReadOnlyField
						label="Seller tax status"
						value={optionLabel(SELLER_TAX_STATUS_OPTIONS, sellerTaxStatus)}
					/>
					<ReadOnlyField
						label="Tax treatment"
						value={optionLabel(TAX_TREATMENT_OPTIONS, taxTreatment)}
					/>
					<ReadOnlyField
						label="VAT rate"
						value={`${compliance?.taxRate ?? 0}%`}
					/>
					<ReadOnlyField
						label="WHT category"
						value={optionLabel(
							WITHHOLDING_CATEGORY_OPTIONS,
							withholdingCategory,
						)}
					/>
					<ReadOnlyField
						label="WHT recipient type"
						value={optionLabel(
							WITHHOLDING_ENTITY_TYPE_OPTIONS,
							compliance?.withholding?.recipientEntityType,
						)}
					/>
					<ReadOnlyField
						label="WHT residency"
						value={optionLabel(
							WITHHOLDING_RESIDENCY_OPTIONS,
							compliance?.withholding?.recipientResidency,
						)}
					/>
				</dl>

				<div className="mt-5 grid gap-3 @sm:grid-cols-2 @2xl:grid-cols-4">
					<CompactMetric
						label="Subtotal"
						value={formatMoney(compliance?.subtotal ?? 0, draft.currency)}
					/>
					<CompactMetric
						label={`${compliance?.taxLabel ?? "VAT"} (${compliance?.taxRate ?? 0}%)`}
						value={formatMoney(compliance?.totalTax ?? 0, draft.currency)}
					/>
					<CompactMetric
						label={`${compliance?.withholdingTaxLabel ?? "WHT"} (${compliance?.withholdingTaxRate ?? 0}%)`}
						value={formatMoney(
							-(compliance?.withholdingTaxAmount ?? 0),
							draft.currency,
						)}
					/>
					<CompactMetric
						label="Net amount payable"
						value={formatMoney(
							compliance ? netPayableFromCompliance(compliance) : 0,
							draft.currency,
						)}
					/>
				</div>

				{compliance?.regulatoryNotice ? (
					<div className="mt-4 rounded-md border border-warn-line bg-warn-soft px-4 py-3 text-sm text-warn">
						{compliance.regulatoryNotice}
					</div>
				) : null}

				{compliance?.warnings.length ? (
					<div className="mt-4 flex flex-wrap gap-2">
						{compliance.warnings.map((warning) => (
							<span
								key={warning}
								className="inline-flex rounded-full border border-warn-line bg-warn-soft px-2.5 py-1 text-[11px] text-warn"
							>
								{warning.replaceAll("_", " ")}
							</span>
						))}
					</div>
				) : null}
			</Section>

			<Section
				title="Line items"
				subtitle="Read-only summary of the invoice lines."
			>
				<ul className="divide-y divide-rule">
					{draft.lineItems.map((item) => (
						<li
							key={item.id}
							className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
						>
							<div className="min-w-0">
								<p className="break-words text-sm font-medium text-ink">
									{item.name || "Untitled item"}
								</p>
								<p className="mt-1 text-xs text-ink-3">
									{item.quantity} × {formatMoney(item.price, draft.currency)}
								</p>
							</div>
							<span className="font-num text-sm font-medium text-ink tabular-nums">
								{formatMoney(item.quantity * item.price, draft.currency)}
							</span>
						</li>
					))}
				</ul>

				<div className="mt-4 w-full max-w-[260px] space-y-2 rounded-md border border-rule bg-paper px-4 py-3">
					<div className="flex items-center justify-between text-sm text-ink-2">
						<span>Subtotal</span>
						<span className="text-ink">
							{formatMoney(compliance?.subtotal ?? 0, draft.currency)}
						</span>
					</div>
					{(compliance?.totalTax ?? 0) > 0 ? (
						<div className="flex items-center justify-between text-sm text-ink-2">
							<span>
								{compliance?.taxLabel ?? "VAT"} ({compliance?.taxRate ?? 0}%)
							</span>
							<span className="text-ink">
								{formatMoney(compliance?.totalTax ?? 0, draft.currency)}
							</span>
						</div>
					) : null}
					{(compliance?.withholdingTaxAmount ?? 0) > 0 ? (
						<div className="flex items-center justify-between text-sm text-ink-2">
							<span>
								{compliance?.withholdingTaxLabel ?? "WHT"} (
								{compliance?.withholdingTaxRate ?? 0}%)
							</span>
							<span className="text-ink">
								-
								{formatMoney(
									compliance?.withholdingTaxAmount ?? 0,
									draft.currency,
								)}
							</span>
						</div>
					) : null}
					<div className="flex items-center justify-between border-t border-rule pt-2 text-sm">
						<span className="text-ink-2">Net payable</span>
						<span className="text-lg font-semibold text-ink">
							{formatMoney(invoiceTotal(draft), draft.currency)}
						</span>
					</div>
				</div>
			</Section>
		</>
	);
}

function DraftNotesReadOnly({ draft }: { draft: InvoiceRecord }) {
	const paymentDetails = draft.paymentDetails?.trim() ?? "";
	const internalNote = editorDocToPlainText(draft.notes);
	return (
		<>
			<dl className="grid gap-4 @sm:grid-cols-2">
				<ReadOnlyField
					label="Payment details"
					value={
						paymentDetails ? (
							<span className="whitespace-pre-wrap">{paymentDetails}</span>
						) : (
							"Not provided"
						)
					}
				/>
				<ReadOnlyField
					label="Internal note"
					value={
						internalNote ? (
							<span className="whitespace-pre-wrap">{internalNote}</span>
						) : (
							"Not provided"
						)
					}
				/>
			</dl>
			{draft.currency.trim().toUpperCase() !== "NGN" ? (
				<p className="mt-3 text-xs text-warn">
					{NIGERIA_FOREIGN_CURRENCY_WARNING}
				</p>
			) : null}
		</>
	);
}

function ScheduledSendControls({
	rescheduleAt,
	onRescheduleAtChange,
	onReschedule,
	onCancelSchedule,
}: {
	rescheduleAt: string;
	onRescheduleAtChange: (value: string) => void;
	onReschedule: () => void;
	onCancelSchedule: () => void;
}) {
	return (
		<div className="mt-3 space-y-2 rounded-md border border-brand-line bg-brand-soft p-3">
			<div className="flex flex-wrap items-end gap-2">
				<label className="text-xs text-ink-3">
					Scheduled send time
					<input
						aria-label="Reschedule invoice"
						type="datetime-local"
						min={new Date(Date.now() + 60_000).toISOString().slice(0, 16)}
						value={rescheduleAt}
						onChange={(event) => onRescheduleAtChange(event.target.value)}
						className="mt-1 block h-9 rounded-md border border-rule bg-paper px-2 text-sm text-ink"
					/>
				</label>
				<Button
					type="button"
					onClick={onReschedule}
					disabled={!rescheduleAt}
					className="h-9"
				>
					Reschedule
				</Button>
				<Button
					type="button"
					variant="ghost"
					onClick={onCancelSchedule}
					className="h-9 border border-danger-line text-danger"
				>
					Cancel schedule
				</Button>
			</div>
		</div>
	);
}

function InvoiceDetailsLoader() {
	return (
		<div
			role="status"
			aria-label="Loading invoice details"
			className="flex min-h-[60vh] items-center justify-center"
		>
			<Spinner size={28} className="text-brand !stroke-brand" />
		</div>
	);
}

function SortableLineItem({
	id,
	children,
}: {
	id: string;
	children: ReactNode;
}) {
	const {
		attributes,
		listeners,
		setNodeRef,
		transform,
		transition,
		isDragging,
	} = useSortable({ id });

	const style = {
		transform: CSS.Transform.toString(transform),
		transition,
		opacity: isDragging ? 0.5 : 1,
	};

	return (
		<div ref={setNodeRef} style={style} className="flex items-start gap-2">
			<button
				type="button"
				className="mt-3 shrink-0 cursor-grab touch-none text-ink-3 hover:text-ink active:cursor-grabbing"
				aria-label="Drag to reorder"
				{...attributes}
				{...listeners}
			>
				<GripVertical className="h-4 w-4" />
			</button>
			<div className="min-w-0 flex-1">{children}</div>
		</div>
	);
}

export function InvoiceDetailsSheet({
	open,
	onOpenChange,
	invoice,
	onSave,
	onStatusChange,
	onRecordPayment,
	onEditDraft,
}: Props) {
	const authState = useUnifiedAuth();
	const userId = authState.data?.user?.id;
	const { client: supabaseClient } = useSupabaseSession(userId);
	// M2: the WORKSPACE's delivery capability, read from the server so a member
	// of a Pro workspace is not shown the upgrade notice their owner does not
	// need. The server refuses a send the plan does not cover; the UI mirrors it.
	const {
		allowed: canDeliver,
		isPending: deliveryPending,
		isError: deliveryError,
		refetch: refetchDelivery,
	} = useWorkspaceDeliveryCapability();
	const requireSupabase = () => {
		if (!supabaseClient || !userId) throw new Error("Session unavailable");
		return { client: supabaseClient, userId };
	};
	const workspaceQuery = useQuery({
		queryKey: ["invoice-details-workspace", userId],
		queryFn: () => {
			const context = requireSupabase();
			return getInvoiceWorkspaceSettings(context.client, context.userId);
		},
		enabled: Boolean(supabaseClient && userId),
	});
	const workspace = workspaceQuery.data;
	// H1: the correction and grace-delete RPCs require role owner|member (a
	// read-only viewer is refused at the database). Hide the write controls once
	// the role resolves to `viewer` so the UI never offers a refused write; the
	// version history stays visible to every member. While the role is still
	// loading (`undefined`) the controls show, exactly as before, and the
	// database refuses a viewer who reaches them.
	const isViewer = workspace?.role === "viewer";
	const submissionGuidanceQuery = useQuery({
		queryKey: ["invoice-submission-guidance", userId, invoice?.id],
		queryFn: async () => {
			const response = await fetch(
				`/api/invoice/submission/${encodeURIComponent(invoice!.id)}`,
				{ credentials: "include" },
			);
			const payload = (await response.json()) as SubmissionGuidanceResponse;
			if (!response.ok || !payload.ok) {
				throw new Error(payload.error ?? "Could not load sandbox status.");
			}
			return payload;
		},
		enabled:
			isEInvoicingEnabled() &&
			Boolean(open && invoice?.id && supabaseClient && userId),
	});
	const [draft, setDraft] = useState<InvoiceRecord | null>(
		invoice ? withDerivedCompliance(invoice) : null,
	);
	const draftRef = useRef(draft);
	draftRef.current = draft;
	const [editing, setEditing] = useState(false);
	const [saving, setSaving] = useState(false);
	const [savePillState, setSavePillState] = useState<
		"idle" | "saved" | "error"
	>("idle");
	const [recipientEmail, setRecipientEmail] = useState("");
	const [paymentReference, setPaymentReference] = useState("");
	const [isSendingEmail, setIsSendingEmail] = useState(false);
	const [isSubmittingEInvoice, setIsSubmittingEInvoice] = useState(false);
	const [submissionScenario, setSubmissionScenario] =
		useState<MockScenario>("success");
	const [submissionError, setSubmissionError] = useState<string | null>(null);
	const [submissionMessage, setSubmissionMessage] = useState<string | null>(
		null,
	);
	const [rescheduleAt, setRescheduleAt] = useState("");
	const [emailStatus, setEmailStatus] = useState<string | null>(null);
	const [showCompliance, setShowCompliance] = useState(false);
	const [showPayment, setShowPayment] = useState(false);
	const [showNotes, setShowNotes] = useState(false);
	// Voiding an issued invoice is irreversible (corrections are credit notes),
	// so it asks first instead of flipping the status on one click (UX-08).
	const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
	const lastSavedSnapshotRef = useRef("");
	const autosaveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const savePillTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const lineItemsScrollRef = useRef<HTMLDivElement | null>(null);
	const pendingLineInputRef = useRef<HTMLInputElement | null>(null);
	const [pendingFocusLineId, setPendingFocusLineId] = useState<string | null>(
		null,
	);

	useEffect(() => {
		const normalizedInvoice = invoice ? withDerivedCompliance(invoice) : null;
		setDraft(normalizedInvoice);
		setEditing(false);
		setSaving(false);
		setEmailStatus(null);
		setRecipientEmail(normalizedInvoice?.compliance?.buyer?.email ?? "");
		setRescheduleAt(
			normalizedInvoice?.scheduledAt
				? new Date(normalizedInvoice.scheduledAt).toISOString().slice(0, 16)
				: "",
		);
		setPaymentReference(normalizedInvoice?.paymentReference ?? "");
		setShowCompliance(false);
		setShowPayment(Boolean(normalizedInvoice?.paymentReference));
		setShowNotes(
			Boolean(normalizedInvoice?.notes || normalizedInvoice?.paymentDetails),
		);
		lastSavedSnapshotRef.current = normalizedInvoice
			? serializeInvoiceDraft(normalizedInvoice)
			: "";
	}, [invoice]);

	useEffect(() => {
		if (!workspace) return;
		setDraft((prev) => {
			if (!prev || prev.compliance?.sellerTaxStatus) return prev;
			return withDerivedCompliance({
				...prev,
				compliance: prev.compliance
					? {
							...prev.compliance,
							sellerTaxStatus:
								(workspace.sellerTaxStatus as SellerTaxStatus | undefined) ??
								"vat_registered",
							taxRuleSetVersion:
								workspace.taxRuleSetVersion ?? NIGERIA_TAX_RULE_SET_VERSION,
						}
					: prev.compliance,
			});
		});
	}, [workspace]);

	useEffect(() => {
		return () => {
			if (autosaveTimeoutRef.current) clearTimeout(autosaveTimeoutRef.current);
			if (savePillTimeoutRef.current) clearTimeout(savePillTimeoutRef.current);
		};
	}, []);

	const showSavePill = (state: "saved" | "error") => {
		if (savePillTimeoutRef.current) clearTimeout(savePillTimeoutRef.current);
		setSavePillState(state);
		savePillTimeoutRef.current = setTimeout(() => {
			setSavePillState("idle");
		}, 1400);
	};

	const persistDraft = async (nextDraft: InvoiceRecord) => {
		const snapshot = serializeInvoiceDraft(nextDraft);
		if (snapshot === lastSavedSnapshotRef.current) {
			return;
		}

		setSaving(true);
		try {
			await Promise.resolve(onSave(withPersistableCompliance(nextDraft)));
			lastSavedSnapshotRef.current = snapshot;
			showSavePill("saved");
		} catch (error) {
			showSavePill("error");
			toast({
				title: "Could not save invoice",
				description: error instanceof Error ? error.message : "Unknown error",
				variant: "error",
			});
			throw error;
		} finally {
			setSaving(false);
		}
	};

	useEffect(() => {
		if (!editing || !draft) return;

		const snapshot = serializeInvoiceDraft(draft);
		if (snapshot === lastSavedSnapshotRef.current) return;

		if (autosaveTimeoutRef.current) clearTimeout(autosaveTimeoutRef.current);
		autosaveTimeoutRef.current = setTimeout(() => {
			const current = draftRef.current;
			if (current) void persistDraft(current).catch(() => undefined);
		}, AUTOSAVE_DEBOUNCE_MS);

		return () => {
			if (autosaveTimeoutRef.current) clearTimeout(autosaveTimeoutRef.current);
		};
	}, [draft, editing, onSave]);

	const updateLine = (
		id: string,
		patch: Partial<Pick<InvoiceLineItem, "name" | "quantity" | "price">>,
	) => {
		setDraft((prev) => {
			if (!prev) return prev;
			return withDerivedCompliance({
				...prev,
				lineItems: prev.lineItems.map((item) =>
					item.id === id ? { ...item, ...patch } : item,
				),
			});
		});
	};

	const addLineItem = () => {
		const nextId = `li-${crypto.randomUUID()}`;
		setDraft((prev) => {
			if (!prev) return prev;
			return withDerivedCompliance({
				...prev,
				lineItems: [
					...prev.lineItems,
					{
						id: nextId,
						name: "",
						quantity: 1,
						price: 0,
					},
				],
			});
		});
		setPendingFocusLineId(nextId);
	};

	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
	);

	const handleDragEnd = (event: DragEndEvent) => {
		const { active, over } = event;
		if (!over || active.id === over.id) return;
		setDraft((prev) => {
			if (!prev) return prev;
			const oldIndex = prev.lineItems.findIndex((i) => i.id === active.id);
			const newIndex = prev.lineItems.findIndex((i) => i.id === over.id);
			if (oldIndex === -1 || newIndex === -1) return prev;
			return withDerivedCompliance({
				...prev,
				lineItems: arrayMove(prev.lineItems, oldIndex, newIndex),
			});
		});
	};

	useEffect(() => {
		if (!pendingFocusLineId) return;
		lineItemsScrollRef.current?.scrollTo({
			top: lineItemsScrollRef.current.scrollHeight,
			behavior: "smooth",
		});
		const focusTimer = window.setTimeout(() => {
			pendingLineInputRef.current?.focus();
			setPendingFocusLineId(null);
		}, 80);
		return () => window.clearTimeout(focusTimer);
	}, [pendingFocusLineId, draft?.lineItems.length]);

	const removeLineItem = (id: string) => {
		setDraft((prev) => {
			if (!prev) return prev;
			if (prev.lineItems.length === 1) {
				return withDerivedCompliance({
					...prev,
					lineItems: [
						{
							id: `li-${crypto.randomUUID()}`,
							name: "",
							quantity: 1,
							price: 0,
						},
					],
				});
			}
			return withDerivedCompliance({
				...prev,
				lineItems: prev.lineItems.filter((item) => item.id !== id),
			});
		});
	};

	const updateCurrency = (nextCurrency: string) => {
		const normalized = nextCurrency.trim().toUpperCase();
		patchDraft((prev) => {
			const currentCurrency = prev.currency.trim().toUpperCase();
			if (currentCurrency === normalized) return prev;
			// M4: switching currency only relabels the document. Line prices are
			// never rewritten from a guessed rate; the live NGN rate is captured
			// server-side when the invoice is issued.
			return {
				...prev,
				currency: normalized,
				template:
					normalized !== "NGN" && prev.template === "Default"
						? "Cross-border"
						: prev.template,
			};
		});
	};

	const patchDraft = (apply: (current: InvoiceRecord) => InvoiceRecord) => {
		setDraft((prev) => (prev ? withDerivedCompliance(apply(prev)) : prev));
	};

	const onSaveDraft = async () => {
		if (!draft) return;
		if (autosaveTimeoutRef.current) clearTimeout(autosaveTimeoutRef.current);
		try {
			await persistDraft(draft);
		} catch {
			return;
		}
	};

	const onResetDraft = () => {
		if (!invoice) return;
		if (autosaveTimeoutRef.current) clearTimeout(autosaveTimeoutRef.current);
		const normalizedInvoice = withDerivedCompliance(invoice);
		setDraft(normalizedInvoice);
		setRecipientEmail(normalizedInvoice.compliance?.buyer?.email ?? "");
		setPaymentReference(normalizedInvoice.paymentReference ?? "");
		lastSavedSnapshotRef.current = serializeInvoiceDraft(normalizedInvoice);
		setSavePillState("idle");
	};

	// M3b: the server already stored the correction. Show the corrected document
	// and mark the snapshot saved so the autosave effect cannot re-write over it.
	const onCorrected = (corrected: InvoiceRecord) => {
		setDraft(corrected);
		lastSavedSnapshotRef.current = serializeInvoiceDraft(corrected);
	};

	// M3b: a grace delete removed the row; close the sheet on the (now stale) id.
	const onGraceDeleted = () => {
		toast({ title: "Invoice deleted", variant: "success" });
		onOpenChange(false);
	};

	const onSendEmail = async () => {
		if (!draft) return;
		const to = recipientEmail.trim().toLowerCase();
		if (!/^\S+@\S+\.\S+$/.test(to)) {
			setEmailStatus("Enter a valid email address.");
			return;
		}

		setIsSendingEmail(true);
		setEmailStatus(null);

		try {
			const response = await fetch(
				`/api/invoice/send/${encodeURIComponent(draft.id)}`,
				{
					method: "POST",
					credentials: "include",
					headers: {
						"Content-Type": "application/json",
					},
					body: JSON.stringify({ to }),
				},
			);

			const payload = await readSendEmailPayload(response);
			if (!response.ok || !payload.ok) {
				setEmailStatus(
					payload.error ?? `Failed to send invoice email (${response.status}).`,
				);
				return;
			}

			setEmailStatus("Invoice email sent.");
		} catch (error) {
			setEmailStatus(
				error instanceof Error
					? error.message
					: "Failed to send invoice email.",
			);
		} finally {
			setIsSendingEmail(false);
		}
	};

	const onRunMockSubmission = async () => {
		if (!draft) return;
		setIsSubmittingEInvoice(true);
		setSubmissionError(null);
		setSubmissionMessage(null);
		try {
			const response = await fetch(
				`/api/invoice/submission/${encodeURIComponent(draft.id)}`,
				{
					method: "POST",
					credentials: "include",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ scenario: submissionScenario }),
				},
			);
			const payload = (await response.json()) as SubmissionGuidanceResponse & {
				message?: string;
				issues?: Array<{ message?: string }>;
				mockClearance?: { irn: string; qrPayload: string };
			};
			if (!response.ok || !payload.ok) {
				setSubmissionError(
					payload.issues
						?.map((issue) => issue.message)
						.filter(Boolean)
						.join(" ") ||
						payload.error ||
						"Could not run the mock sandbox submission.",
				);
				return;
			}
			setSubmissionMessage(payload.message ?? "Mock sandbox run completed.");
			if (payload.mockClearance) {
				setDraft((previous) =>
					previous
						? {
								...previous,
								fiscalization: {
									status: "mock_cleared",
									provider: "mock",
									environment: "sandbox",
									mock: true,
									mockIrn: payload.mockClearance?.irn,
									qrCodePayload: payload.mockClearance?.qrPayload,
								},
							}
						: previous,
				);
			}
			await submissionGuidanceQuery.refetch();
		} catch {
			setSubmissionError("Could not run the mock sandbox submission.");
		} finally {
			setIsSubmittingEInvoice(false);
		}
	};

	const onReschedule = async () => {
		if (!draft) return;
		try {
			const context = requireSupabase();
			await reschedule(context.client, context.userId, {
				invoiceId: draft.id,
				scheduledAt: new Date(rescheduleAt).toISOString(),
			});
			setDraft((p) =>
				p ? { ...p, scheduledAt: Date.parse(rescheduleAt) } : p,
			);
			toast({ title: "Invoice rescheduled", variant: "success" });
		} catch (error) {
			toast({
				title: "Could not reschedule",
				description: error instanceof Error ? error.message : "Try again.",
				variant: "error",
			});
		}
	};

	const onCancelSchedule = async () => {
		if (!draft) return;
		const context = requireSupabase();
		await cancelSchedule(context.client, context.userId, draft.id);
		setDraft((p) =>
			p ? { ...p, status: "draft", scheduledAt: undefined } : p,
		);
		toast({ title: "Schedule canceled", variant: "success" });
	};

	const activityItems = draft
		? [
				{
					id: "created",
					label: "Invoice created",
					meta: new Date(draft.createdAt).toLocaleDateString(),
					description: "Invoice record created.",
					icon: FileText,
				},
				...(draft.lifecycle?.sentAt
					? [
							{
								id: "sent",
								label: "Invoice sent",
								meta: new Date(draft.lifecycle.sentAt).toLocaleDateString(),
								description: "Invoice email submitted for delivery.",
								icon: Send,
							},
						]
					: []),
				...(draft.lifecycle?.emailDeliveredAt
					? [
							{
								id: "delivered",
								label: "Email delivered",
								meta: new Date(
									draft.lifecycle.emailDeliveredAt,
								).toLocaleDateString(),
								description: "Delivery provider accepted the invoice email.",
								icon: Send,
							},
						]
					: []),
				...(draft.lifecycle?.firstViewedAt
					? [
							{
								id: "viewed",
								label: "First viewed",
								meta: new Date(
									draft.lifecycle.firstViewedAt,
								).toLocaleDateString(),
								description: "Recipient opened the invoice.",
								icon: ExternalLink,
							},
						]
					: []),
				{
					id: "due",
					label: "Payment due",
					meta: formatDate(draft.dueDate),
					description: "Expected settlement date for this invoice.",
					icon: CalendarClock,
				},
				...(draft.lifecycle?.paymentReceivedAt
					? [
							{
								id: "paid",
								label: "Payment received",
								meta: new Date(
									draft.lifecycle.paymentReceivedAt,
								).toLocaleDateString(),
								description: "Payment confirmed.",
								icon: CheckCircle2,
							},
						]
					: []),
				{
					id: "status",
					label: "Current status",
					meta:
						draft.status === "partially-paid"
							? "PARTIALLY PAID"
							: draft.status.toUpperCase(),
					description: "Latest workflow state applied to this invoice.",
					icon: CheckCircle2,
				},
			]
		: [];

	// Drafts are edited in the full composer (`onEditDraft`); the sheet only
	// reads a draft back. Issued invoices keep the existing inline surface with
	// its correction/version-history controls.
	const draftIssued = draft ? isInvoiceIssued(draft) : false;

	return (
		<>
			<Sheet open={open} onOpenChange={onOpenChange}>
				<SheetContent
					side="right"
					contentClassName="w-full sm:max-w-[680px] lg:max-w-[760px] p-0"
					className="flex h-full min-h-0 flex-col border-rule bg-paper p-0 text-ink bg-none"
					title={draft ? `Edit ${draft.invoiceNumber}` : "Edit invoice"}
				>
					{draft ? (
						<>
							<div className="border-b border-rule bg-paper px-6 py-5">
								<SheetHeader className="space-y-0 text-left">
									<div className="flex items-start justify-between gap-6">
										<div>
											<SheetTitle className="text-[28px] font-semibold tracking-[-0.03em] text-ink">
												{
													INVOICE_DOCUMENT_TYPE_LABELS[
														draft.documentType ?? "standard"
													]
												}{" "}
												· {draft.invoiceNumber}
											</SheetTitle>
											<SheetDescription className="mt-2 text-sm text-ink-2">
												{draftIssued
													? "Edit the live invoice without leaving the list view."
													: "Review this draft here, then open the composer to edit it."}
											</SheetDescription>
										</div>
										<div className="grid gap-1 text-right text-sm text-ink-2">
											<div>
												<span className="text-ink-3">Customer:</span>{" "}
												<span className="text-ink">
													{draft.customerName || "Unassigned"}
												</span>
											</div>
											<div>
												<span className="text-ink-3">Amount:</span>{" "}
												<span className="text-ink">
													{formatMoney(invoiceTotal(draft), draft.currency)}
												</span>
											</div>
										</div>
									</div>
								</SheetHeader>
							</div>

							<div className="@container flex-1 overflow-y-auto px-6 py-6">
								<div className="space-y-6">
									{draftIssued ? (
										<>
											<Section
												title="Invoice details"
												subtitle="Core billing information and dates."
											>
												<div className="mb-5 grid gap-3 @sm:grid-cols-2 @2xl:grid-cols-4">
													<CompactMetric
														label="Issue date"
														value={formatDate(draft.issueDate)}
													/>
													<CompactMetric
														label="Due date"
														value={formatDate(draft.dueDate)}
													/>
													<CompactMetric
														label="Status"
														value={draft.status.toUpperCase()}
													/>
													<CompactMetric
														label="Total"
														value={formatMoney(
															invoiceTotal(draft),
															draft.currency,
														)}
													/>
												</div>

												<div className="grid min-w-0 gap-4 @sm:grid-cols-2">
													<Field label="Invoice number">
														<Input
															value={draft.invoiceNumber}
															onChange={(event) =>
																patchDraft((prev) => ({
																	...prev,
																	invoiceNumber:
																		event.target.value.toUpperCase(),
																}))
															}
															className="h-10 rounded-md border-rule bg-paper text-ink"
														/>
													</Field>
													<Field label="Customer name">
														<Input
															value={draft.customerName}
															onChange={(event) =>
																patchDraft((prev) => ({
																	...prev,
																	customerName: event.target.value,
																	compliance: prev.compliance
																		? {
																				...prev.compliance,
																				buyer: {
																					...prev.compliance.buyer,
																					legalName: event.target.value,
																				},
																			}
																		: prev.compliance,
																}))
															}
															className="h-10 rounded-md border-rule bg-paper text-ink"
														/>
													</Field>
													<Field label="Customer PO number">
														<Input
															value={draft.customerPoNumber ?? ""}
															onChange={(event) =>
																patchDraft((prev) => ({
																	...prev,
																	customerPoNumber: event.target.value.slice(
																		0,
																		80,
																	),
																}))
															}
															placeholder="PO number from the client"
															className="h-10 rounded-md border-rule bg-paper text-ink"
														/>
													</Field>
													<Field label="Issue date">
														<DatePicker
															value={draft.issueDate}
															onChange={(v) =>
																patchDraft((prev) => ({
																	...prev,
																	issueDate: v,
																}))
															}
														/>
													</Field>
													<Field label="Due date">
														<DatePicker
															value={draft.dueDate}
															onChange={(v) =>
																patchDraft((prev) => ({ ...prev, dueDate: v }))
															}
														/>
													</Field>
													<div>
														<Field label="Currency">
															<select
																value={draft.currency}
																onChange={(event) =>
																	updateCurrency(event.target.value)
																}
																className="h-10 w-full rounded-md border border-rule bg-paper px-3 text-sm text-ink outline-none"
															>
																{CURRENCY_OPTIONS.map((option) => (
																	<option key={option} value={option}>
																		{option}
																	</option>
																))}
															</select>
														</Field>
														{draft.currency.trim().toUpperCase() !== "NGN" ? (
															<p className="mt-2 text-xs text-ink-3">
																{draft.exchangeRate
																	? `NGN rate captured at issue: ${formatMoney(
																			draft.exchangeRate,
																			"NGN",
																		)} per 1 ${draft.currency.trim().toUpperCase()}${
																			draft.exchangeRateSource
																				? ` · ${draft.exchangeRateSource}`
																				: ""
																		}${
																			draft.exchangeRateCapturedAt
																				? ` · ${new Date(
																						draft.exchangeRateCapturedAt,
																					).toLocaleDateString("en-NG")}`
																				: ""
																		}`
																	: "The live NGN rate is captured when this invoice is issued. NGN figures are for reporting and tax only."}
															</p>
														) : null}
													</div>
													<Field label="Template">
														<Input
															value={draft.template}
															onChange={(event) =>
																patchDraft((prev) => ({
																	...prev,
																	template: event.target.value,
																}))
															}
															className="h-10 rounded-md border-rule bg-paper text-ink"
														/>
													</Field>
												</div>
											</Section>

											<Section
												title="Nigeria compliance"
												subtitle="Keep TIN, VAT, WHT, and settlement guidance aligned with the live invoice."
											>
												{!showCompliance ? (
													<Button
														type="button"
														variant="ghost"
														onClick={() => setShowCompliance(true)}
														className="h-9 rounded-md border border-rule bg-paper px-4 text-sm text-ink-2 hover:bg-paper-2 hover:text-ink"
													>
														Review compliance settings
													</Button>
												) : (
													<>
														<div className="grid gap-4 @sm:grid-cols-2">
															<Field label="Seller TIN">
																<Input
																	value={draft.compliance?.seller?.taxId ?? ""}
																	onChange={(event) =>
																		patchDraft((prev) => ({
																			...prev,
																			compliance: prev.compliance
																				? {
																						...prev.compliance,
																						seller: {
																							...prev.compliance.seller,
																							taxId: event.target.value,
																						},
																					}
																				: prev.compliance,
																		}))
																	}
																	placeholder="10-12 digit TIN"
																	className="h-10 rounded-md border-rule bg-paper text-ink"
																/>
															</Field>
															{draft.status === "scheduled" ? (
																<ScheduledSendControls
																	rescheduleAt={rescheduleAt}
																	onRescheduleAtChange={setRescheduleAt}
																	onReschedule={() => void onReschedule()}
																	onCancelSchedule={() =>
																		void onCancelSchedule()
																	}
																/>
															) : null}
															<Field label="CAC RC Number">
																<Input
																	value={
																		draft.compliance?.seller?.rcNumber ?? ""
																	}
																	onChange={(event) =>
																		patchDraft((prev) => ({
																			...prev,
																			compliance: prev.compliance
																				? {
																						...prev.compliance,
																						seller: {
																							...prev.compliance.seller,
																							rcNumber:
																								event.target.value.toUpperCase(),
																						},
																					}
																				: prev.compliance,
																		}))
																	}
																	placeholder="RC-1234567"
																	className="h-10 rounded-md border-rule bg-paper text-ink"
																/>
															</Field>
															<Field label="Buyer TIN">
																<Input
																	value={draft.compliance?.buyer?.taxId ?? ""}
																	onChange={(event) =>
																		patchDraft((prev) => ({
																			...prev,
																			compliance: prev.compliance
																				? {
																						...prev.compliance,
																						buyer: {
																							...prev.compliance.buyer,
																							taxId: event.target.value,
																						},
																					}
																				: prev.compliance,
																		}))
																	}
																	placeholder="10-12 digit TIN"
																	className="h-10 rounded-md border-rule bg-paper text-ink"
																/>
															</Field>
															<Field label="Buyer email for reminders">
																<Input
																	value={draft.compliance?.buyer?.email ?? ""}
																	onChange={(event) => {
																		const value = event.target.value;
																		setRecipientEmail(value);
																		patchDraft((prev) => ({
																			...prev,
																			compliance: prev.compliance
																				? {
																						...prev.compliance,
																						buyer: {
																							...prev.compliance.buyer,
																							email: value,
																						},
																					}
																				: prev.compliance,
																		}));
																	}}
																	placeholder="client@email.com"
																	className="h-10 rounded-md border-rule bg-paper text-ink"
																/>
															</Field>
															<Field label="Seller country">
																<select
																	value={
																		draft.compliance?.seller?.countryCode ??
																		"NG"
																	}
																	onChange={(event) =>
																		patchDraft((prev) => ({
																			...prev,
																			compliance: prev.compliance
																				? {
																						...prev.compliance,
																						seller: {
																							...prev.compliance.seller,
																							countryCode: event.target
																								.value as JurisdictionCode,
																						},
																					}
																				: prev.compliance,
																		}))
																	}
																	className="h-10 w-full rounded-md border border-rule bg-paper px-3 text-sm text-ink outline-none"
																>
																	{JURISDICTION_OPTIONS.map((option) => (
																		<option
																			key={option.value}
																			value={option.value}
																		>
																			{option.label}
																		</option>
																	))}
																</select>
															</Field>
															<Field label="Buyer country">
																<select
																	value={
																		draft.compliance?.buyer?.countryCode ?? "NG"
																	}
																	onChange={(event) =>
																		patchDraft((prev) => ({
																			...prev,
																			compliance: prev.compliance
																				? {
																						...prev.compliance,
																						buyer: {
																							...prev.compliance.buyer,
																							countryCode: event.target
																								.value as JurisdictionCode,
																						},
																						placeOfSupply: (prev.compliance
																							.placeOfSupply ??
																							event.target
																								.value) as JurisdictionCode,
																					}
																				: prev.compliance,
																		}))
																	}
																	className="h-10 w-full rounded-md border border-rule bg-paper px-3 text-sm text-ink outline-none"
																>
																	{JURISDICTION_OPTIONS.map((option) => (
																		<option
																			key={option.value}
																			value={option.value}
																		>
																			{option.label}
																		</option>
																	))}
																</select>
															</Field>
															<Field label="Seller tax status">
																<select
																	value={
																		draft.compliance?.sellerTaxStatus ??
																		"vat_registered"
																	}
																	onChange={(event) =>
																		patchDraft((prev) => ({
																			...prev,
																			compliance: prev.compliance
																				? {
																						...prev.compliance,
																						sellerTaxStatus: event.target
																							.value as SellerTaxStatus,
																						taxRuleSetVersion:
																							prev.compliance
																								.taxRuleSetVersion ??
																							NIGERIA_TAX_RULE_SET_VERSION,
																					}
																				: prev.compliance,
																		}))
																	}
																	className="h-10 w-full rounded-md border border-rule bg-paper px-3 text-sm text-ink outline-none"
																>
																	{SELLER_TAX_STATUS_OPTIONS.map((option) => (
																		<option
																			key={option.value}
																			value={option.value}
																		>
																			{option.label}
																		</option>
																	))}
																</select>
															</Field>
															<Field label="Tax treatment">
																<select
																	value={
																		draft.compliance?.taxTreatment ?? "none"
																	}
																	onChange={(event) =>
																		patchDraft((prev) => ({
																			...prev,
																			compliance: prev.compliance
																				? {
																						...prev.compliance,
																						taxTreatment: event.target
																							.value as TaxTreatment,
																					}
																				: prev.compliance,
																		}))
																	}
																	className="h-10 w-full rounded-md border border-rule bg-paper px-3 text-sm text-ink outline-none"
																>
																	{TAX_TREATMENT_OPTIONS.map((option) => (
																		<option
																			key={option.value}
																			value={option.value}
																		>
																			{option.label}
																		</option>
																	))}
																</select>
															</Field>
															<Field label="VAT rate %">
																<Input
																	type="number"
																	min={0}
																	step={0.5}
																	value={draft.compliance?.taxRate ?? 0}
																	onChange={(event) =>
																		patchDraft((prev) => ({
																			...prev,
																			compliance: prev.compliance
																				? {
																						...prev.compliance,
																						taxRate:
																							Number(event.target.value) || 0,
																					}
																				: prev.compliance,
																		}))
																	}
																	className="h-10 rounded-md border-rule bg-paper text-ink"
																/>
															</Field>
															<Field label="WHT category">
																<select
																	value={
																		draft.compliance?.withholding?.category ??
																		"none"
																	}
																	onChange={(event) =>
																		patchDraft((prev) => ({
																			...prev,
																			compliance: prev.compliance
																				? {
																						...prev.compliance,
																						withholding: {
																							...(prev.compliance.withholding ??
																								defaultWithholdingSelection()),
																							category: event.target
																								.value as WithholdingCategory,
																						},
																					}
																				: prev.compliance,
																		}))
																	}
																	className="h-10 w-full rounded-md border border-rule bg-paper px-3 text-sm text-ink outline-none"
																>
																	{WITHHOLDING_CATEGORY_OPTIONS.map(
																		(option) => (
																			<option
																				key={option.value}
																				value={option.value}
																			>
																				{option.label}
																			</option>
																		),
																	)}
																</select>
															</Field>
															<Field label="WHT recipient type">
																<select
																	value={
																		draft.compliance?.withholding
																			?.recipientEntityType ?? "corporate"
																	}
																	onChange={(event) =>
																		patchDraft((prev) => ({
																			...prev,
																			compliance: prev.compliance
																				? {
																						...prev.compliance,
																						withholding: {
																							...(prev.compliance.withholding ??
																								defaultWithholdingSelection()),
																							recipientEntityType: event.target
																								.value as WithholdingRecipientEntityType,
																						},
																					}
																				: prev.compliance,
																		}))
																	}
																	className="h-10 w-full rounded-md border border-rule bg-paper px-3 text-sm text-ink outline-none"
																>
																	{WITHHOLDING_ENTITY_TYPE_OPTIONS.map(
																		(option) => (
																			<option
																				key={option.value}
																				value={option.value}
																			>
																				{option.label}
																			</option>
																		),
																	)}
																</select>
															</Field>
															<Field label="WHT residency">
																<select
																	value={
																		draft.compliance?.withholding
																			?.recipientResidency ?? "resident"
																	}
																	onChange={(event) =>
																		patchDraft((prev) => ({
																			...prev,
																			compliance: prev.compliance
																				? {
																						...prev.compliance,
																						withholding: {
																							...(prev.compliance.withholding ??
																								defaultWithholdingSelection()),
																							recipientResidency: event.target
																								.value as WithholdingRecipientResidency,
																						},
																					}
																				: prev.compliance,
																		}))
																	}
																	className="h-10 w-full rounded-md border border-rule bg-paper px-3 text-sm text-ink outline-none"
																>
																	{WITHHOLDING_RESIDENCY_OPTIONS.map(
																		(option) => (
																			<option
																				key={option.value}
																				value={option.value}
																			>
																				{option.label}
																			</option>
																		),
																	)}
																</select>
															</Field>
														</div>

														<div className="mt-5 grid gap-3 @sm:grid-cols-2 @2xl:grid-cols-4">
															<CompactMetric
																label="Subtotal"
																value={formatMoney(
																	draft.compliance?.subtotal ?? 0,
																	draft.currency,
																)}
															/>
															<CompactMetric
																label={`${draft.compliance?.taxLabel ?? "VAT"} (${draft.compliance?.taxRate ?? 0}%)`}
																value={formatMoney(
																	draft.compliance?.totalTax ?? 0,
																	draft.currency,
																)}
															/>
															<CompactMetric
																label={`${draft.compliance?.withholdingTaxLabel ?? "WHT"} (${draft.compliance?.withholdingTaxRate ?? 0}%)`}
																value={formatMoney(
																	-(
																		draft.compliance?.withholdingTaxAmount ?? 0
																	),
																	draft.currency,
																)}
															/>
															<CompactMetric
																label="Net amount payable"
																value={formatMoney(
																	draft.compliance
																		? netPayableFromCompliance(draft.compliance)
																		: 0,
																	draft.currency,
																)}
															/>
														</div>

														{draft.compliance?.regulatoryNotice ? (
															<div className="mt-4 rounded-md border border-warn-line bg-warn-soft px-4 py-3 text-sm text-warn">
																{draft.compliance.regulatoryNotice}
															</div>
														) : null}

														{draft.compliance?.warnings.length ? (
															<div className="mt-4 flex flex-wrap gap-2">
																{draft.compliance.warnings.map((warning) => (
																	<span
																		key={warning}
																		className="inline-flex rounded-full border border-warn-line bg-warn-soft px-2.5 py-1 text-[11px] text-warn"
																	>
																		{warning.replaceAll("_", " ")}
																	</span>
																))}
															</div>
														) : null}
													</>
												)}
											</Section>

											<Section
												title="Line items"
												subtitle="Update quantities, pricing, and descriptions."
											>
												<div className="hidden grid-cols-[minmax(0,1.35fr)_72px_minmax(0,1fr)_minmax(0,1.15fr)_32px] gap-2 px-1 text-xs font-medium text-ink-2 @2xl:grid">
													<span>Description</span>
													<span>Quantity</span>
													<span>Unit price</span>
													<span className="text-right">Line total</span>
													<span />
												</div>

												<div
													ref={lineItemsScrollRef}
													className="max-h-[420px] space-y-3 overflow-y-auto pr-1"
												>
													<DndContext
														sensors={sensors}
														collisionDetection={closestCenter}
														onDragEnd={handleDragEnd}
													>
														<SortableContext
															items={draft.lineItems.map((i) => i.id)}
															strategy={verticalListSortingStrategy}
														>
															{draft.lineItems.map((item) => (
																<SortableLineItem key={item.id} id={item.id}>
																	<div className="rounded-md border border-rule bg-paper p-3 @2xl:border-0 @2xl:bg-transparent @2xl:p-0">
																		<div className="grid min-w-0 gap-2 @2xl:grid-cols-[minmax(0,1.35fr)_72px_minmax(0,1fr)_minmax(0,1.15fr)_32px] @2xl:items-center">
																			<div>
																				<div className="mb-2 text-[11px] text-ink-3 @2xl:hidden">
																					Description
																				</div>
																				<Input
																					ref={
																						item.id === pendingFocusLineId
																							? pendingLineInputRef
																							: undefined
																					}
																					value={item.name}
																					onChange={(event) =>
																						updateLine(item.id, {
																							name: event.target.value,
																						})
																					}
																					placeholder="Item description"
																					className="h-10 rounded-md border-rule bg-paper text-ink"
																				/>
																			</div>
																			<div>
																				<div className="mb-2 text-[11px] text-ink-3 @2xl:hidden">
																					Quantity
																				</div>
																				<NumberStepperInput
																					disabled={false}
																					value={item.quantity}
																					min={1}
																					step={1}
																					label="Quantity"
																					onChange={(quantity) =>
																						updateLine(item.id, { quantity })
																					}
																				/>
																			</div>
																			<div>
																				<div className="mb-2 text-[11px] text-ink-3 @2xl:hidden">
																					Unit price
																				</div>
																				<NumberStepperInput
																					disabled={false}
																					value={item.price}
																					min={0}
																					step={0.01}
																					label="Unit price"
																					onChange={(price) =>
																						updateLine(item.id, { price })
																					}
																				/>
																			</div>
																			<div>
																				<div className="mb-2 text-[11px] text-ink-3 @2xl:hidden">
																					Line total
																				</div>
																				<div className="flex h-10 items-center justify-between rounded-md border border-rule bg-paper px-3 text-sm font-medium text-ink @2xl:justify-end">
																					<span className="@2xl:hidden text-ink-3">
																						Total
																					</span>
																					<span className="text-right">
																						{formatMoney(
																							item.quantity * item.price,
																							draft.currency,
																						)}
																					</span>
																				</div>
																			</div>
																			<div className="flex items-end @2xl:block">
																				<button
																					type="button"
																					onClick={() =>
																						removeLineItem(item.id)
																					}
																					className="inline-flex h-10 w-11 items-center justify-center rounded-md border border-rule bg-paper text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink"
																					aria-label="Remove line item"
																				>
																					<X className="h-4 w-4" />
																				</button>
																			</div>
																		</div>
																	</div>
																</SortableLineItem>
															))}
														</SortableContext>
													</DndContext>

													<div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-3">
														<Button
															type="button"
															variant="ghost"
															onClick={addLineItem}
															className="h-10 rounded-md border border-rule bg-paper px-4 text-sm text-ink-2 hover:bg-paper-2 hover:text-ink"
														>
															<Plus className="mr-2 h-4 w-4" />
															Add line item
														</Button>
														<div className="w-full max-w-[260px] space-y-2 rounded-md border border-rule bg-paper px-4 py-3">
															<div className="flex items-center justify-between text-sm text-ink-2">
																<span>Subtotal</span>
																<span className="text-ink">
																	{formatMoney(
																		draft.compliance?.subtotal ?? 0,
																		draft.currency,
																	)}
																</span>
															</div>
															{(draft.compliance?.totalTax ?? 0) > 0 ? (
																<div className="flex items-center justify-between text-sm text-ink-2">
																	<span>
																		{draft.compliance?.taxLabel ?? "VAT"} (
																		{draft.compliance?.taxRate ?? 0}%)
																	</span>
																	<span className="text-ink">
																		{formatMoney(
																			draft.compliance?.totalTax ?? 0,
																			draft.currency,
																		)}
																	</span>
																</div>
															) : null}
															{(draft.compliance?.withholdingTaxAmount ?? 0) >
															0 ? (
																<div className="flex items-center justify-between text-sm text-ink-2">
																	<span>
																		{draft.compliance?.withholdingTaxLabel ??
																			"WHT"}{" "}
																		({draft.compliance?.withholdingTaxRate ?? 0}
																		%)
																	</span>
																	<span className="text-ink">
																		-
																		{formatMoney(
																			draft.compliance?.withholdingTaxAmount ??
																				0,
																			draft.currency,
																		)}
																	</span>
																</div>
															) : null}
															<div className="flex items-center justify-between border-t border-rule pt-2 text-sm">
																<span className="text-ink-2">Net payable</span>
																<span className="text-lg font-semibold text-ink">
																	{formatMoney(
																		invoiceTotal(draft),
																		draft.currency,
																	)}
																</span>
															</div>
														</div>
													</div>
												</div>
											</Section>
										</>
									) : (
										<>
											<DraftDocumentSummary draft={draft} />
											{draft.status === "scheduled" ? (
												<Section
													title="Scheduled send"
													subtitle="Change or cancel when this draft is sent."
												>
													<ScheduledSendControls
														rescheduleAt={rescheduleAt}
														onRescheduleAtChange={setRescheduleAt}
														onReschedule={() => void onReschedule()}
														onCancelSchedule={() => void onCancelSchedule()}
													/>
												</Section>
											) : null}
										</>
									)}

									<div className="grid gap-6 @2xl:grid-cols-2">
										<Section title="Status">
											<div className="space-y-3">
												<div className="rounded-md border border-rule bg-paper px-3 py-2 text-sm capitalize text-ink">
													{draft.status === "unpaid"
														? "sent"
														: draft.status.replace("-", " ")}
												</div>
												<div className="grid gap-2 @sm:grid-cols-2">
													<Button
														type="button"
														variant="ghost"
														disabled={!onRecordPayment || draft.balance <= 0}
														onClick={async () => {
															if (!onRecordPayment) return;
															try {
																await onRecordPayment(
																	draft.id,
																	draft.balance,
																	paymentReference.trim() || undefined,
																);
															} catch {
																// The route already toasted the reason; keep the sheet honest.
																return;
															}
															setDraft((prev) =>
																prev
																	? {
																			...prev,
																			paymentAmount: prev.total,
																			balance: 0,
																			status: "paid",
																			paymentReference:
																				paymentReference.trim() ||
																				prev.paymentReference,
																		}
																	: prev,
															);
														}}
														className="h-9 whitespace-nowrap rounded-md border border-brand-line bg-brand-soft px-3 text-sm font-medium text-brand-on-soft hover:bg-brand-soft hover:text-brand-on-soft"
													>
														Mark as paid
													</Button>
													<Button
														type="button"
														variant="ghost"
														disabled={
															!onStatusChange || draft.status === "canceled"
														}
														onClick={() => setCancelConfirmOpen(true)}
														className="h-9 rounded-md border border-danger-line bg-danger-soft px-3 text-sm text-danger hover:bg-danger-soft"
													>
														Cancel invoice
													</Button>
													<AlertDialog
														open={cancelConfirmOpen}
														onOpenChange={setCancelConfirmOpen}
													>
														<AlertDialogContent className="border-rule bg-paper-2 text-ink">
															<AlertDialogHeader>
																<AlertDialogTitle>
																	Cancel this invoice?
																</AlertDialogTitle>
																<AlertDialogDescription className="text-ink-3">
																	The invoice stays on record with its number,
																	but it can no longer be paid or edited.
																	Corrections are issued as a credit note — this
																	cannot be undone.
																</AlertDialogDescription>
															</AlertDialogHeader>
															<AlertDialogFooter>
																<AlertDialogCancel className="border-rule bg-transparent text-ink-2 hover:bg-paper-3">
																	Keep invoice
																</AlertDialogCancel>
																<AlertDialogAction
																	onClick={(event) => {
																		event.preventDefault();
																		if (!onStatusChange) return;
																		setCancelConfirmOpen(false);
																		void (async () => {
																			try {
																				await onStatusChange(
																					draft.id,
																					"canceled",
																				);
																			} catch {
																				// The route already toasted the reason; keep the sheet honest.
																				return;
																			}
																			setDraft((prev) =>
																				prev
																					? {
																							...prev,
																							status: "canceled",
																							canceledAt: Date.now(),
																						}
																					: prev,
																			);
																		})();
																	}}
																	className="bg-danger text-paper hover:bg-danger"
																>
																	Cancel invoice
																</AlertDialogAction>
															</AlertDialogFooter>
														</AlertDialogContent>
													</AlertDialog>
												</div>
											</div>
										</Section>

										<EInvoicingOnly>
											<Section title="E-invoicing sandbox">
												<div className="space-y-3">
													<p className="rounded-md border border-warning-line bg-warning-soft p-3 text-sm text-ink">
														<strong>MOCK SANDBOX — NOT NRS CLEARED.</strong> No
														invoice is submitted to or cleared by an external
														provider, NRS, or MBS.
													</p>
													<label
														htmlFor="mock-submission-scenario"
														className="block text-xs font-medium text-ink-2"
													>
														Mock result scenario
													</label>
													<select
														id="mock-submission-scenario"
														value={submissionScenario}
														onChange={(event) =>
															setSubmissionScenario(
																event.target.value as MockScenario,
															)
														}
														className="h-10 w-full rounded-md border border-rule bg-paper px-3 text-sm text-ink outline-none"
													>
														<option value="success">
															Accepted mock submission
														</option>
														<option value="rejection">
															Mock buyer TIN rejection
														</option>
														<option value="timeout">Mock timeout</option>
														<option value="duplicate">Mock duplicate</option>
														<option value="cleared">
															Mock-cleared demo artifacts
														</option>
													</select>
													<Button
														type="button"
														variant="ghost"
														disabled={
															isSubmittingEInvoice ||
															["completed", "rejected", "dead_letter"].includes(
																submissionGuidanceQuery.data?.status ?? "",
															)
														}
														onClick={onRunMockSubmission}
														className="h-9 rounded-md border border-rule bg-paper px-4 text-sm text-ink-2 hover:bg-paper-2 hover:text-ink"
													>
														{isSubmittingEInvoice
															? "Running mock scenario…"
															: "Run mock sandbox scenario"}
													</Button>
													{submissionGuidanceQuery.data?.status ? (
														<p className="text-xs text-ink-2">
															Stored sandbox status:{" "}
															{submissionGuidanceQuery.data.status}.
														</p>
													) : null}
													{submissionMessage ? (
														<p role="status" className="text-sm text-ink-2">
															{submissionMessage}
														</p>
													) : null}
													{submissionError ? (
														<p role="alert" className="text-sm text-danger">
															{submissionError}
														</p>
													) : null}
													{submissionGuidanceQuery.data?.rejectionGuidance ? (
														<div className="rounded-md border border-danger-line bg-danger-soft p-3 text-sm">
															<p className="font-medium text-danger">
																Invoice needs a fix
															</p>
															<p className="mt-1 text-ink-2">
																{
																	submissionGuidanceQuery.data.rejectionGuidance
																		.fix
																}
															</p>
														</div>
													) : null}
													{draft.fiscalization?.status === "mock_cleared" &&
													draft.fiscalization.mock === true &&
													draft.fiscalization.provider === "mock" ? (
														<div className="rounded-md border border-rule bg-paper-2 p-3 text-sm">
															<p className="font-semibold">
																MOCK SANDBOX — NOT NRS CLEARED
															</p>
															<p className="mt-1 text-ink-2">
																Mock IRN: {draft.fiscalization.mockIrn}
															</p>
														</div>
													) : null}
												</div>
											</Section>
										</EInvoicingOnly>

										<Section title="Share">
											{deliveryPending ? (
												<p className="text-xs text-ink-2">
													Checking your plan…
												</p>
											) : deliveryError ? (
												// H-4: a failed capability read must not read as
												// "delivery is paid" — a Pro workspace would be
												// told to upgrade by its own network error.
												<div className="flex flex-col items-start gap-2">
													<p role="alert" className="text-xs text-danger">
														Could not check your plan just now.
													</p>
													<Button
														type="button"
														variant="ghost"
														onClick={() => {
															void refetchDelivery();
														}}
														className="h-8 rounded-md border border-rule bg-paper px-3 text-xs text-ink-2 hover:bg-paper-2 hover:text-ink"
													>
														Retry
													</Button>
												</div>
											) : !canDeliver ? (
												<DeliveryUpgradeNotice />
											) : (
												<div className="space-y-3">
													<div>
														<label
															htmlFor="invoice-share-recipient-email"
															id="invoice-share-recipient-email-label"
															className="mb-2 block text-xs font-medium text-ink-2"
														>
															Recipient email
														</label>
														<div className="flex gap-2">
															<Input
																id="invoice-share-recipient-email"
																value={recipientEmail}
																onChange={(event) =>
																	setRecipientEmail(event.target.value)
																}
																type="email"
																placeholder="client@email.com"
																className="h-10 rounded-md border-rule bg-paper text-ink"
															/>
															<Button
																type="button"
																onClick={onSendEmail}
																disabled={isSendingEmail}
																variant="ghost"
																aria-label="Send invoice email"
																title="Send invoice email"
																aria-describedby="invoice-share-recipient-email-label"
																className="h-10 rounded-md border border-rule bg-paper px-3 hover:bg-paper-2"
															>
																{isSendingEmail ? (
																	<Spinner size={16} />
																) : (
																	<Send className="h-4 w-4" />
																)}
															</Button>
														</div>
														{emailStatus ? (
															<p className="mt-2 text-xs text-ink-2">
																{emailStatus}
															</p>
														) : null}
													</div>

													{draft.token ? (
														<div className="flex flex-wrap gap-2">
															<a
																href={invoiceShareLinks(draft).telegramHref}
																target="_blank"
																rel="noreferrer"
																aria-label="Share on Telegram"
																title="Share on Telegram"
																className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-rule bg-paper text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink"
															>
																<FaTelegram className="h-4 w-4" />
															</a>
															<a
																href={invoiceShareLinks(draft).whatsappHref}
																target="_blank"
																rel="noreferrer"
																aria-label="Share on WhatsApp"
																title="Share on WhatsApp"
																className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-rule bg-paper text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink"
															>
																<FaWhatsapp className="h-4 w-4" />
															</a>
															<button
																type="button"
																onClick={async () => {
																	const links = invoiceShareLinks(draft);
																	if (navigator.share) {
																		const label =
																			INVOICE_DOCUMENT_TYPE_LABELS[
																				draft.documentType ?? "standard"
																			];
																		await navigator.share({
																			title: `${label} ${draft.invoiceNumber}`,
																			text: `${label} ${draft.invoiceNumber} for ${draft.customerName}`,
																			url: links.publicUrl,
																		});
																		return;
																	}
																	await navigator.clipboard.writeText(
																		links.publicUrl,
																	);
																}}
																aria-label="Share invoice link"
																title="Share invoice link"
																className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-rule bg-paper text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink"
															>
																<Share2 className="h-4 w-4" />
															</button>
															<button
																type="button"
																onClick={() =>
																	window.open(
																		`/i/${draft.token}`,
																		"_blank",
																		"noopener,noreferrer",
																	)
																}
																aria-label="Open invoice in new tab"
																title="Open invoice in new tab"
																className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-rule bg-paper text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink"
															>
																<ExternalLink className="h-4 w-4" />
															</button>
															<button
																type="button"
																onClick={() =>
																	void navigator.clipboard.writeText(
																		invoiceShareLinks(draft).publicUrl,
																	)
																}
																aria-label="Copy invoice link"
																title="Copy invoice link"
																className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-rule bg-paper text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink"
															>
																<Copy className="h-4 w-4" />
															</button>
															<a
																href={`/api/invoice/download/${encodeURIComponent(draft.token)}`}
																target="_blank"
																rel="noreferrer"
																aria-label="Download invoice PDF"
																title="Download invoice PDF"
																className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-rule bg-paper text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink"
															>
																<ArrowDownToLine className="h-4 w-4" />
															</a>
														</div>
													) : (
														<p className="text-xs text-ink-2">
															The public link is created the first time this
															invoice is sent.
														</p>
													)}
												</div>
											)}
										</Section>
									</div>

									{isInvoiceIssued(draft) ? (
										<Section
											title="Corrections & history"
											subtitle="Correct this issued invoice in place, or review its stored versions."
										>
											<div className="space-y-5">
												{isViewer ? null : (
													<CorrectInvoiceDialog
														invoice={draft}
														client={supabaseClient}
														userId={userId}
														onCorrected={onCorrected}
													/>
												)}
												<InvoiceVersionHistory
													invoiceId={draft.id}
													currentVersion={draft.version ?? 1}
													client={supabaseClient}
													userId={userId}
												/>
												{isViewer ? null : (
													<GraceDeleteInvoiceControl
														invoice={draft}
														client={supabaseClient}
														userId={userId}
														onDeleted={onGraceDeleted}
													/>
												)}
											</div>
										</Section>
									) : null}

									<Section title="Payment">
										{!showPayment ? (
											<Button
												type="button"
												variant="ghost"
												onClick={() => setShowPayment(true)}
												className="h-9 rounded-md border border-rule bg-paper px-4 text-sm text-ink-2 hover:bg-paper-2 hover:text-ink"
											>
												Add payment details
											</Button>
										) : (
											<div className="grid gap-4">
												<Field label="Payment reference">
													<Input
														value={paymentReference}
														onChange={(event) =>
															setPaymentReference(event.target.value)
														}
														placeholder="Transfer ref, bank ref, or receipt no."
														className="h-10 rounded-md border-rule bg-paper text-ink"
													/>
													<p className="mt-2 text-xs text-ink-2">
														Enter the reference, then use “Mark as paid” in the
														Status section above.
													</p>
												</Field>
											</div>
										)}
									</Section>

									<PaymentClaimsSection invoice={draft} />

									<Section
										title="Notes"
										subtitle="Use Bank Name, Account Name, and a 10-digit account number for Nigerian transfers."
									>
										{draftIssued ? (
											!showNotes ? (
												<Button
													type="button"
													variant="ghost"
													onClick={() => setShowNotes(true)}
													className="h-9 rounded-md border border-rule bg-paper px-4 text-sm text-ink-2 hover:bg-paper-2 hover:text-ink"
												>
													Add notes & payment instructions
												</Button>
											) : (
												<div className="grid gap-4 @sm:grid-cols-2">
													<Field label="Payment details">
														<textarea
															value={draft.paymentDetails ?? ""}
															onChange={(event) =>
																patchDraft((prev) => ({
																	...prev,
																	paymentDetails: event.target.value,
																}))
															}
															className="min-h-32 w-full rounded-md border border-rule bg-paper px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3"
															placeholder={
																"Bank Name: Zenith Bank\nAccount Name: Invoicly Studio\nAccount Number: 0123456789"
															}
														/>
														{draft.currency.trim().toUpperCase() !== "NGN" ? (
															<p className="mt-2 text-xs text-warn">
																{NIGERIA_FOREIGN_CURRENCY_WARNING}
															</p>
														) : null}
													</Field>
													<div>
														<span className="mb-2 block text-xs font-medium text-ink-2">
															Internal note
														</span>
														<NotesEditor
															key={draft.id}
															initialContent={toEditorDoc(draft.notes)}
															ariaLabel="Internal note"
															onChange={(content) =>
																patchDraft((prev) => ({
																	...prev,
																	notes:
																		(content as EditorDoc | undefined) ??
																		undefined,
																}))
															}
															className="min-h-32 w-full rounded-md border border-rule bg-paper px-3 py-2 outline-none"
															placeholder="Private context for the team"
														/>
													</div>
												</div>
											)
										) : (
											<DraftNotesReadOnly draft={draft} />
										)}
									</Section>

									<Section title="Activity">
										<div className="space-y-3">
											{activityItems.map((item) => {
												const Icon = item.icon;
												return (
													<div
														key={item.id}
														className="rounded-md border border-rule bg-paper px-3 py-3"
													>
														<div className="flex items-start justify-between gap-3">
															<div className="flex items-start gap-3">
																<div className="mt-0.5 flex h-8 w-8 items-center justify-center rounded-md border border-ok-line bg-brand-soft text-ok">
																	<Icon className="h-4 w-4" />
																</div>
																<div>
																	<p className="text-sm font-medium text-ink">
																		{item.label}
																	</p>
																	<p className="mt-1 text-xs text-ink-2">
																		{item.description}
																	</p>
																</div>
															</div>
															<p className="text-xs text-ink-3">{item.meta}</p>
														</div>
													</div>
												);
											})}
										</div>
									</Section>
								</div>
							</div>

							<div className="shrink-0 border-t border-rule bg-paper-2 px-6 py-4">
								{draftIssued ? (
									<div className="flex items-center justify-between gap-4">
										<div className="text-sm text-ink-2">
											{saving ? "Saving changes..." : ""}
										</div>
										<div className="flex items-center gap-3">
											<Button
												type="button"
												variant="ghost"
												onClick={onResetDraft}
												className="h-10 rounded-md border border-rule bg-paper px-4 text-sm text-ink-2 hover:bg-paper-2 hover:text-ink"
											>
												Reset
											</Button>
											<Button
												type="button"
												onClick={onSaveDraft}
												disabled={saving}
												className="h-10 rounded-md bg-brand-hi px-4 text-sm font-medium text-brand-ink hover:brightness-90"
											>
												{saving ? (
													<>
														<Spinner size={16} className="mr-2" />
														Saving
													</>
												) : (
													"Save invoice"
												)}
											</Button>
										</div>
									</div>
								) : (
									<div className="flex flex-wrap items-center justify-between gap-4">
										<p className="text-sm text-ink-2">
											This draft is read-only here. Open the composer to change
											its details.
										</p>
										<Button
											type="button"
											onClick={() => onEditDraft?.(draft.id)}
											className="h-10 rounded-md bg-brand-hi px-4 text-sm font-medium text-brand-ink hover:brightness-90"
										>
											Edit invoice
										</Button>
									</div>
								)}
							</div>
						</>
					) : (
						<InvoiceDetailsLoader />
					)}
				</SheetContent>
			</Sheet>
			{savePillState !== "idle" ? (
				<div className="pointer-events-none fixed bottom-6 left-1/2 z-[110] -translate-x-1/2">
					<div
						className={`inline-flex items-center rounded-md border px-3 py-1.5 text-[12px] font-medium shadow-[0_14px_30px_rgba(0,0,0,0.35)] ${
							savePillState === "saved"
								? "border-ok-line bg-ok-soft text-ok"
								: "border-danger-line bg-danger-soft text-danger"
						}`}
					>
						{savePillState === "saved" ? "Saved" : "Could not save"}
					</div>
				</div>
			) : null}
		</>
	);
}
