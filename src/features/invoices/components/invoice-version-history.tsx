import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { Spinner } from "#/components/ui/spinner";
import { formatMoney } from "#/features/invoices/format";
import { listInvoiceVersions } from "#/server/data/invoices";
import type { Supabase } from "#/server/data/workspaces";

type Props = {
	invoiceId: string;
	/** Bumps the read after a correction so the new version appears at once. */
	currentVersion?: number;
	client: Supabase | null;
	userId: string | undefined;
};

function actorLabel(actorType: "user" | "system") {
	return actorType === "system" ? "System" : "Operator";
}

function formatTimestamp(value: number) {
	if (!Number.isFinite(value) || value <= 0) return "Unknown time";
	return new Date(value).toLocaleString();
}

/**
 * M3b — the workspace version trail for one invoice (D6/SPEC M3).
 *
 * Reads every stored version through the workspace RLS read and lists it
 * newest-first, including superseded documents (read-only). Nothing here is
 * public: the workspace sees the whole trail, the live link sees only the
 * current version's marker.
 */
export function InvoiceVersionHistory({
	invoiceId,
	currentVersion,
	client,
	userId,
}: Props) {
	const query = useQuery({
		queryKey: [
			"invoice-versions",
			userId ?? "none",
			invoiceId,
			Math.max(Number(currentVersion ?? 1), 1),
		],
		queryFn: () => {
			if (!client || !userId) throw new Error("Session unavailable");
			return listInvoiceVersions(client, userId, invoiceId);
		},
		enabled: Boolean(client && userId && invoiceId),
	});

	const versions = query.data ?? [];
	const canRead = Boolean(client && userId && invoiceId);

	return (
		<div className="min-w-0">
			<h4 className="text-sm font-medium text-ink">Version history</h4>
			<p className="mt-1 text-sm text-ink-2">
				Every stored version, newest first. Superseded copies are read-only.
			</p>

			{!canRead ? (
				<p className="mt-3 text-sm text-ink-2">
					Version history is unavailable until your session is ready.
				</p>
			) : query.isPending && !query.data ? (
				<p
					role="status"
					className="mt-3 flex items-center gap-2 text-sm text-ink-2"
				>
					<Spinner size={14} /> Loading versions…
				</p>
			) : query.isError ? (
				<p role="alert" className="mt-3 text-sm text-danger">
					Could not load the version history for this invoice.
				</p>
			) : versions.length === 0 ? (
				<p className="mt-3 text-sm text-ink-2">
					No corrections yet. This invoice is on its first version.
				</p>
			) : (
				<ul className="mt-3 space-y-2">
					{versions.map((version) => {
						const isCurrent =
							version.version === Math.max(Number(currentVersion ?? 1), 1);
						return (
							<li
								key={version.version}
								className="rounded-md border border-rule bg-paper px-3 py-3"
							>
								<details className="group">
									<summary className="cursor-pointer list-none">
										<span className="flex flex-wrap items-center justify-between gap-2">
											<span className="flex items-center gap-2 text-sm font-medium text-ink">
												Version {version.version}
												{isCurrent ? (
													<span className="inline-flex rounded-full border border-ok-line bg-brand-soft px-2 py-0.5 text-[11px] text-ok">
														Current
													</span>
												) : (
													<span className="inline-flex rounded-full border border-rule bg-paper-2 px-2 py-0.5 text-[11px] text-ink-3">
														Superseded
													</span>
												)}
											</span>
											<span className="flex items-center gap-1.5">
												<span className="text-xs text-ink-3">
													{formatTimestamp(version.createdAt)}
												</span>
												{/* Visible expand affordance: `list-none` hides the
												 * native marker, so the chevron carries the state. */}
												<ChevronDown
													className="h-4 w-4 flex-none text-ink-3 transition-transform group-open:rotate-180"
													aria-hidden="true"
												/>
											</span>
										</span>
										<span className="mt-1 block text-xs text-ink-2">
											{actorLabel(version.actorType)} · {version.reason}
										</span>
									</summary>

									<div className="mt-3 space-y-2 border-t border-rule pt-3 text-xs text-ink-2">
										<div className="grid gap-1 sm:grid-cols-2">
											<p>
												<span className="text-ink-3">Customer:</span>{" "}
												{version.invoice.customerName || "—"}
											</p>
											<p>
												<span className="text-ink-3">PO number:</span>{" "}
												{version.invoice.customerPoNumber || "—"}
											</p>
											<p>
												<span className="text-ink-3">Issue date:</span>{" "}
												{version.invoice.issueDate}
											</p>
											<p>
												<span className="text-ink-3">Due date:</span>{" "}
												{version.invoice.dueDate}
											</p>
										</div>
										{version.invoice.internalNotes ? (
											<p>
												<span className="text-ink-3">Internal note:</span>{" "}
												{version.invoice.internalNotes}
											</p>
										) : null}
										<ul className="space-y-1">
											{version.invoice.lineItems.map((line) => (
												<li
													key={line.id}
													className="flex justify-between gap-3"
												>
													<span className="min-w-0 truncate text-ink">
														{line.name || "Untitled line"}
													</span>
													<span className="shrink-0">
														{line.quantity} ×{" "}
														{formatMoney(line.price, version.invoice.currency)}
													</span>
												</li>
											))}
										</ul>
										<p className="flex justify-between border-t border-rule pt-2 text-sm">
											<span className="text-ink-2">Stored total</span>
											<span className="font-medium text-ink">
												{formatMoney(
													version.invoice.total,
													version.invoice.currency,
												)}
											</span>
										</p>
									</div>
								</details>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}
