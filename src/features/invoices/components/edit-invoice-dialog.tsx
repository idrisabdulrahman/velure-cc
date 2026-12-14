import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "#/components/ui/dialog";
import type { InvoiceRecord } from "#/features/invoices/types";
import { CreateInvoicePanel } from "./create-invoice-panel";

type EditInvoiceDialogProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** The DRAFT invoice to edit. Issued invoices never use this path. */
	invoice: InvoiceRecord | null | undefined;
	/** Called after an edit-mode save succeeds, with the invoice id. */
	onSaved?: (invoiceId: string) => void;
};

/**
 * Wide dialog hosting the full invoice composer (`CreateInvoicePanel`) in page
 * layout, prefilled from an existing DRAFT invoice. Editing here updates the
 * existing row rather than creating a new one (see `initialInvoice` in the
 * composer).
 */
export function EditInvoiceDialog({
	open,
	onOpenChange,
	invoice,
	onSaved,
}: EditInvoiceDialogProps) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				className="max-h-[90vh] w-[94vw] max-w-[1100px] overflow-y-auto overscroll-contain rounded-lg border-rule bg-paper p-0 text-ink"
				aria-describedby={undefined}
			>
				<div className="sr-only">
					<DialogTitle>Edit {invoice?.invoiceNumber ?? "invoice"}</DialogTitle>
					<DialogDescription>
						Edit this draft invoice in the full composer.
					</DialogDescription>
				</div>
				{invoice ? (
					<CreateInvoicePanel
						mode="page"
						initialInvoice={invoice}
						onSaved={onSaved}
					/>
				) : null}
			</DialogContent>
		</Dialog>
	);
}
