import { useState } from "react";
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
import { Spinner } from "#/components/ui/spinner";
import type { InvoiceRecord } from "#/features/invoices/types";
import {
	evaluateInvoiceGraceDelete,
	issuedAtForInvoice,
} from "#/features/invoices/versions";
import { isInvoiceIssued } from "#/server/data/invoice-numbering";
import { remove } from "#/server/data/invoices";
import type { Supabase } from "#/server/data/workspaces";
import { graceDeleteRefusalMessage } from "./correction-copy";

type Props = {
	invoice: InvoiceRecord;
	client: Supabase | null;
	userId: string | undefined;
	onDeleted: () => void;
};

/**
 * The UI's best-effort mirror of the server's delivery evidence: a real email
 * delivery, or a delivery stamp that is not merely the sent time. A marked-sent
 * invoice with no delivery event stays eligible server-side, so `sentAt` alone
 * must not hide the control. Exported for a focused unit test.
 */
export function isDeliveredForGraceDelete(invoice: InvoiceRecord): boolean {
	const lifecycle = invoice.lifecycle ?? {};
	if (typeof lifecycle.emailDeliveredAt === "number") return true;
	const sentAt =
		typeof lifecycle.sentAt === "number" ? lifecycle.sentAt : undefined;
	return (
		typeof invoice.deliveredAt === "number" && invoice.deliveredAt !== sentAt
	);
}

/**
 * M3b — the grace-delete control (D6/SPEC M3).
 *
 * Offered only for a never-delivered, unpaid issued invoice inside the single
 * 24-hour window (`INVOICE_GRACE_DELETE_WINDOW_MS`). The server re-checks every
 * condition under a row lock, so a refusal that races the UI still wins and its
 * stable code is translated here instead of swallowed. Deleting is
 * irreversible, so it is confirmed first; a delivered or paid invoice never
 * shows the control at all.
 */
export function GraceDeleteInvoiceControl({
	invoice,
	client,
	userId,
	onDeleted,
}: Props) {
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [refusal, setRefusal] = useState<string | null>(null);

	const decision = evaluateInvoiceGraceDelete({
		issued: isInvoiceIssued(invoice),
		status: invoice.status,
		// The server's delivery evidence is the `invoice_delivery_events` row, and
		// a marked-sent invoice whose email never recorded an event stays
		// never-delivered (M3 decision). The sheet cannot read that table, so it
		// treats a real email delivery (or a delivery stamp distinct from the
		// sent time) as delivered and treats "sent" alone as still eligible —
		// matching the server rather than hiding a server-allowed action.
		delivered: isDeliveredForGraceDelete(invoice),
		hasPayments:
			Number(invoice.paymentAmount ?? 0) > 0 ||
			Boolean(invoice.paidAt) ||
			Boolean(invoice.paymentReference),
		issuedAt: issuedAtForInvoice(invoice),
		now: Date.now(),
	});

	if (!isInvoiceIssued(invoice) || !decision.allowed) return null;

	const onConfirm = async () => {
		setRefusal(null);
		if (!client || !userId) {
			setRefusal("Your session is not ready yet. Try again in a moment.");
			return;
		}
		setDeleting(true);
		try {
			await remove(client, userId, invoice.id);
			setConfirmOpen(false);
			onDeleted();
		} catch (error) {
			setConfirmOpen(false);
			setRefusal(graceDeleteRefusalMessage(error));
		} finally {
			setDeleting(false);
		}
	};

	return (
		<div className="min-w-0">
			<Button
				type="button"
				variant="ghost"
				onClick={() => setConfirmOpen(true)}
				className="h-9 rounded-md border border-danger-line bg-danger-soft px-4 text-sm text-danger hover:bg-danger-soft"
			>
				Delete invoice
			</Button>
			<p className="mt-2 text-xs text-ink-3">
				A never-delivered issued invoice can be deleted for 24 hours after it is
				issued. Deleting is permanent.
			</p>

			{refusal ? (
				<p role="alert" className="mt-2 text-sm text-danger">
					{refusal}
				</p>
			) : null}

			<AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
				<AlertDialogContent className="border-rule bg-paper-2 text-ink">
					<AlertDialogHeader>
						<AlertDialogTitle>Delete {invoice.invoiceNumber}?</AlertDialogTitle>
						<AlertDialogDescription className="text-ink-3">
							This permanently removes the invoice and its number. This cannot
							be undone. If it has been delivered or paid, use Cancel or Correct
							instead.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel
							disabled={deleting}
							className="border-rule bg-transparent text-ink-2 hover:bg-paper-3"
						>
							Keep invoice
						</AlertDialogCancel>
						<AlertDialogAction
							disabled={deleting}
							onClick={(event) => {
								event.preventDefault();
								void onConfirm();
							}}
							className="bg-danger text-paper hover:bg-danger"
						>
							{deleting ? (
								<>
									<Spinner size={16} className="mr-2" />
									Deleting
								</>
							) : (
								"Delete permanently"
							)}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
