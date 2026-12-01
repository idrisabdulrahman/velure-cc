import { createLazyFileRoute } from "@tanstack/react-router";
import { CreateInvoicePanel } from "#/features/invoices/components/create-invoice-panel";
import { useCanWrite } from "#/lib/use-entitlement";

export const Route = createLazyFileRoute("/invoices/new")({
	component: NewInvoice,
});

function NewInvoice() {
	const canMutate = useCanWrite();
	return (
		<div className="mx-auto max-w-295 px-4 pb-8 pt-2 sm:px-6">
			{/* The composer renders its own headings below the fold; this gives the
			 * page the single level-1 heading the shell's route contract expects. */}
			<h1 className="sr-only">New invoice</h1>
			{canMutate ? (
				<CreateInvoicePanel mode="page" />
			) : (
				<p className="mt-6 rounded-md border border-warn-line bg-warn-soft px-4 py-3 text-sm leading-6 text-ink">
					Your free trial ended or you have reached the 10-invoice trial limit,
					so invoices cannot be created. Reading, exports, and workspace
					switching still work. Upgrade from Settings to resume.
				</p>
			)}
		</div>
	);
}
