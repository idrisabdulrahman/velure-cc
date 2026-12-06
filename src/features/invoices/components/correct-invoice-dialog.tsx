import { type FormEvent, useEffect, useId, useState } from "react";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { Input } from "#/components/ui/input";
import { Spinner } from "#/components/ui/spinner";
import { toast } from "#/components/ui/use-toast";
import type { InvoiceRecord } from "#/features/invoices/types";
import type { InvoiceCorrectionPatch } from "#/features/invoices/versions";
import { correctInvoice } from "#/server/data/invoices";
import type { Supabase } from "#/server/data/workspaces";
import { correctionErrorMessage } from "./correction-copy";

type Props = {
	invoice: InvoiceRecord;
	client: Supabase | null;
	userId: string | undefined;
	/**
	 * The corrected document as the server now holds it, for the parent sheet to
	 * display. Only the whitelisted, non-money fields are merged by the dialog —
	 * money is never recomputed here.
	 */
	onCorrected: (corrected: InvoiceRecord) => void;
};

/**
 * M3b — correct an issued invoice in place (D6/SPEC M3).
 *
 * The dialog edits ONLY the fields `public.correct_invoice` accepts that do not
 * touch money: customer name, customer PO number, issue/due date, payment
 * details, payment link and the internal note. Line items, tax/compliance,
 * currency, numbering, document type, the customer link and the tenant are
 * deliberately unreachable, so a correction can never renumber or re-price an
 * invoice. A reason is required; the server keeps the superseded version and no
 * buyer email is ever sent from this path.
 */
export function CorrectInvoiceDialog({
	invoice,
	client,
	userId,
	onCorrected,
}: Props) {
	const fieldId = useId();
	const [open, setOpen] = useState(false);
	const [customerName, setCustomerName] = useState(invoice.customerName ?? "");
	const [customerPoNumber, setCustomerPoNumber] = useState(
		invoice.customerPoNumber ?? "",
	);
	const [issueDate, setIssueDate] = useState(invoice.issueDate);
	const [dueDate, setDueDate] = useState(invoice.dueDate);
	const [paymentDetails, setPaymentDetails] = useState(
		invoice.paymentDetails ?? "",
	);
	const [paymentLink, setPaymentLink] = useState(invoice.paymentLink ?? "");
	const [internalNotes, setInternalNotes] = useState(
		invoice.internalNotes ?? "",
	);
	const [reason, setReason] = useState("");
	const [error, setError] = useState<string | null>(null);
	// H-4: `aria-invalid` marks only the reason field's own validation failure,
	// not every submit error (a session/server failure is not a bad reason).
	const [reasonInvalid, setReasonInvalid] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const errorId = `${fieldId}-error`;

	// Re-seed the form when the sheet moves to a different invoice.
	useEffect(() => {
		setCustomerName(invoice.customerName ?? "");
		setCustomerPoNumber(invoice.customerPoNumber ?? "");
		setIssueDate(invoice.issueDate);
		setDueDate(invoice.dueDate);
		setPaymentDetails(invoice.paymentDetails ?? "");
		setPaymentLink(invoice.paymentLink ?? "");
		setInternalNotes(invoice.internalNotes ?? "");
		setReason("");
		setError(null);
		setReasonInvalid(false);
	}, [invoice.id]);

	const currentVersion = Math.max(Number(invoice.version ?? 1), 1);

	const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!client || !userId) {
			setReasonInvalid(false);
			setError("Your session is not ready yet. Try again in a moment.");
			return;
		}
		if (!reason.trim()) {
			setReasonInvalid(true);
			setError("A correction reason is required.");
			return;
		}

		setSubmitting(true);
		setError(null);
		setReasonInvalid(false);
		try {
			// Only whitelisted, non-money fields travel; `correctInvoice` copies
			// the stored line items and compliance snapshot unchanged.
			const patch: InvoiceCorrectionPatch = {
				customerName,
				customerPoNumber,
				issueDate,
				dueDate,
				paymentDetails,
				paymentLink,
				internalNotes,
			};
			const result = await correctInvoice(client, userId, {
				id: invoice.id,
				reason: reason.trim(),
				...patch,
			});

			// Mirror the server's own normalization for display; never recompute.
			const corrected: InvoiceRecord = {
				...invoice,
				customerName: customerName.trim() || invoice.customerName,
				customerPoNumber: customerPoNumber.trim() || undefined,
				issueDate,
				dueDate,
				paymentDetails: paymentDetails || undefined,
				paymentLink: paymentLink || undefined,
				internalNotes: internalNotes || undefined,
				version: result.version,
				correctedAt: result.correctedAt,
				updatedAt: Date.now(),
			};
			onCorrected(corrected);
			toast({
				title: `Corrected to version ${result.version}`,
				variant: "success",
			});
			setOpen(false);
		} catch (submitError) {
			setError(correctionErrorMessage(submitError));
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<Button
				type="button"
				variant="ghost"
				onClick={() => setOpen(true)}
				className="h-9 rounded-md border border-rule bg-paper px-4 text-sm text-ink-2 hover:bg-paper-2 hover:text-ink"
			>
				Correct invoice
			</Button>
			<DialogContent className="max-h-[calc(100svh-24px)] w-[calc(100vw-24px)] max-w-lg overflow-y-auto p-6">
				<DialogHeader>
					<DialogTitle>Correct {invoice.invoiceNumber}</DialogTitle>
					<DialogDescription>
						Saving stores the current version and applies these changes to the
						live link (version {currentVersion} → {currentVersion + 1}). The
						buyer is not emailed.
					</DialogDescription>
				</DialogHeader>

				<form onSubmit={onSubmit} noValidate className="space-y-4">
					<div className="grid min-w-0 gap-4 sm:grid-cols-2">
						<div>
							<label
								htmlFor={`${fieldId}-customer`}
								className="mb-2 block text-xs font-medium text-ink-2"
							>
								Customer name
							</label>
							<Input
								id={`${fieldId}-customer`}
								value={customerName}
								onChange={(event) => setCustomerName(event.target.value)}
								className="h-10 rounded-md border-rule bg-paper text-ink"
							/>
						</div>
						<div>
							<label
								htmlFor={`${fieldId}-po`}
								className="mb-2 block text-xs font-medium text-ink-2"
							>
								Customer PO number
							</label>
							<Input
								id={`${fieldId}-po`}
								value={customerPoNumber}
								onChange={(event) => setCustomerPoNumber(event.target.value)}
								className="h-10 rounded-md border-rule bg-paper text-ink"
							/>
						</div>
						<div>
							<label
								htmlFor={`${fieldId}-issue`}
								className="mb-2 block text-xs font-medium text-ink-2"
							>
								Issue date
							</label>
							<Input
								id={`${fieldId}-issue`}
								type="date"
								value={issueDate.slice(0, 10)}
								onChange={(event) => setIssueDate(event.target.value)}
								className="h-10 rounded-md border-rule bg-paper text-ink"
							/>
						</div>
						<div>
							<label
								htmlFor={`${fieldId}-due`}
								className="mb-2 block text-xs font-medium text-ink-2"
							>
								Due date
							</label>
							<Input
								id={`${fieldId}-due`}
								type="date"
								value={dueDate.slice(0, 10)}
								onChange={(event) => setDueDate(event.target.value)}
								className="h-10 rounded-md border-rule bg-paper text-ink"
							/>
						</div>
						<div className="sm:col-span-2">
							<label
								htmlFor={`${fieldId}-link`}
								className="mb-2 block text-xs font-medium text-ink-2"
							>
								Payment link
							</label>
							<Input
								id={`${fieldId}-link`}
								value={paymentLink}
								onChange={(event) => setPaymentLink(event.target.value)}
								placeholder="https://…"
								className="h-10 rounded-md border-rule bg-paper text-ink"
							/>
						</div>
						<div className="sm:col-span-2">
							<label
								htmlFor={`${fieldId}-details`}
								className="mb-2 block text-xs font-medium text-ink-2"
							>
								Payment details
							</label>
							<textarea
								id={`${fieldId}-details`}
								value={paymentDetails}
								onChange={(event) => setPaymentDetails(event.target.value)}
								className="min-h-20 w-full rounded-md border border-rule bg-paper px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3"
								placeholder="Bank Name, Account Name and account number"
							/>
						</div>
						<div className="sm:col-span-2">
							<label
								htmlFor={`${fieldId}-internal`}
								className="mb-2 block text-xs font-medium text-ink-2"
							>
								Internal note
							</label>
							<textarea
								id={`${fieldId}-internal`}
								value={internalNotes}
								onChange={(event) => setInternalNotes(event.target.value)}
								className="min-h-20 w-full rounded-md border border-rule bg-paper px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3"
								placeholder="Private context for the team"
							/>
						</div>
					</div>

					<div>
						<label
							htmlFor={`${fieldId}-reason`}
							className="mb-2 block text-xs font-medium text-ink-2"
						>
							Reason for the correction
						</label>
						<Input
							id={`${fieldId}-reason`}
							required
							aria-required="true"
							aria-invalid={reasonInvalid}
							aria-describedby={error ? errorId : undefined}
							value={reason}
							onChange={(event) => {
								setReason(event.target.value);
								if (event.target.value.trim()) setReasonInvalid(false);
							}}
							placeholder="e.g. Corrected the client's billing address"
							className="h-10 rounded-md border-rule bg-paper text-ink"
						/>
					</div>

					{error ? (
						<p id={errorId} role="alert" className="text-sm text-danger">
							{error}
						</p>
					) : null}

					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							onClick={() => setOpen(false)}
							disabled={submitting}
							className="h-10 rounded-md border border-rule bg-paper px-4 text-sm text-ink-2 hover:bg-paper-2 hover:text-ink"
						>
							Cancel
						</Button>
						<Button
							type="submit"
							disabled={submitting}
							className="h-10 rounded-md bg-brand-hi px-4 text-sm font-medium text-brand-ink hover:brightness-90"
						>
							{submitting ? (
								<>
									<Spinner size={16} className="mr-2" />
									Saving
								</>
							) : (
								"Save correction"
							)}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
