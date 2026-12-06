import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
	Archive,
	ArrowRight,
	CheckCircle2,
	Pencil,
	Plus,
	Target,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Callout } from "#/components/redesign/callout";
import { EmptyState } from "#/components/redesign/empty-state";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { PanelLoader } from "#/components/ui/panel-loader";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "#/components/ui/sheet";
import { Textarea } from "#/components/ui/textarea";
import { toast } from "#/components/ui/use-toast";
import { formatMoney } from "#/features/invoices/format";
import { useUnifiedAuth } from "#/lib/auth-hook";
import {
	archiveOpportunity,
	convertOpportunityToProforma,
	createOpportunity,
	fetchPipelineBoard,
	moveOpportunityStage,
	updateOpportunity,
} from "#/lib/pipeline-api";
import { useSupabaseSession } from "#/lib/supabase-session";
import { useCanWrite } from "#/lib/use-entitlement";
import { useWorkspaceCapabilities } from "#/lib/use-workspace-capabilities";
import { listClients } from "#/server/data/clients";
import type { OpportunityRecord } from "#/server/data/pipeline";
import { PipelineUpgradeNotice } from "./pipeline-upgrade-notice";

/**
 * M6a — the pipeline board.
 *
 * Columns are the workspace's editable stage set; a card is an opportunity
 * linked to an existing client. Stage moves and conversion are audited
 * server-side. Drag-and-drop is deliberately deferred: the per-card stage
 * selector keeps the board keyboard-accessible.
 */

type FormState = {
	clientId: string;
	stageId: string;
	title: string;
	value: string;
	notes: string;
};

const emptyForm = (stageId: string): FormState => ({
	clientId: "",
	stageId,
	title: "",
	value: "",
	notes: "",
});

function parseValue(raw: string): number | undefined {
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	const parsed = Number(trimmed);
	return Number.isFinite(parsed) ? parsed : undefined;
}

export function PipelineBoard() {
	const authState = useUnifiedAuth();
	const userId = authState.data?.user?.id;
	const { client: supabaseClient } = useSupabaseSession(userId);
	const queryClient = useQueryClient();
	const canRead = Boolean(supabaseClient && userId);
	const canWrite = useCanWrite();
	// G2: the pipeline is Pro. The server refuses a Free/Starter workspace; this
	// owner-resolved read only chooses between the board and an honest upgrade
	// state (a member of a Pro workspace is allowed too).
	const { hasCapability, isPending: capabilitiesPending } =
		useWorkspaceCapabilities();
	const canUsePipeline = hasCapability("crm");

	const [sheetOpen, setSheetOpen] = useState(false);
	const [editing, setEditing] = useState<OpportunityRecord | null>(null);
	const [form, setForm] = useState<FormState>(emptyForm(""));
	const [busy, setBusy] = useState(false);
	// H-4: associate each visible Label with its control (the invoice sheet's
	// generated-id pattern). One base id keeps the five fields distinct and
	// stable across renders.
	const fieldId = useId();

	const boardQuery = useQuery({
		queryKey: ["pipeline-board", userId ?? "none"],
		queryFn: () => fetchPipelineBoard(),
		enabled: canRead && canUsePipeline,
	});

	// Same cache key the dashboard layout uses for its client count, so the
	// board's name lookup adds no extra read on a normal page load.
	const clientsQuery = useQuery({
		queryKey: ["supabase-clients", userId ?? "none", ""],
		queryFn: () => {
			if (!supabaseClient || !userId)
				throw new Error("Supabase session unavailable.");
			return listClients(supabaseClient, userId, { q: "", status: "all" });
		},
		enabled: canRead && canUsePipeline,
		staleTime: 60_000,
	});

	const stages = boardQuery.data?.stages ?? [];
	const opportunities = boardQuery.data?.opportunities ?? [];
	const clients = (clientsQuery.data ?? []).filter(
		(entry) => entry.status !== "archived",
	);
	const clientsById = useMemo(
		() => new Map(clients.map((entry) => [entry.id, entry])),
		[clients],
	);

	const opportunitiesByStage = useMemo(() => {
		const map = new Map<string, OpportunityRecord[]>();
		for (const stage of stages) map.set(stage.id, []);
		for (const opportunity of opportunities) {
			const bucket = map.get(opportunity.stageId);
			if (bucket) bucket.push(opportunity);
		}
		return map;
	}, [stages, opportunities]);

	const firstStageId = stages[0]?.id ?? "";

	// H-4: a disabled control must say why. The read-only case is shown once as a
	// visible note and mirrored as `title` on the three controls it disables;
	// the create button also distinguishes "no clients yet" from "no stages".
	const readOnly = !canWrite;
	const createDisabledReason = readOnly
		? "Read-only access"
		: stages.length === 0
			? "This workspace has no pipeline stages yet."
			: clients.length === 0
				? "Add a client before creating an opportunity."
				: undefined;

	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: ["pipeline-board"] });

	const openCreate = () => {
		setEditing(null);
		setForm(emptyForm(firstStageId));
		setSheetOpen(true);
	};

	const openEdit = (opportunity: OpportunityRecord) => {
		setEditing(opportunity);
		setForm({
			clientId: opportunity.clientId,
			stageId: opportunity.stageId,
			title: opportunity.title,
			value: opportunity.value === null ? "" : String(opportunity.value),
			notes: opportunity.notes ?? "",
		});
		setSheetOpen(true);
	};

	const onMove = async (opportunity: OpportunityRecord, stageId: string) => {
		if (stageId === opportunity.stageId) return;
		try {
			await moveOpportunityStage(opportunity.id, stageId);
			await refresh();
		} catch (error) {
			toast({
				title: "Could not move opportunity",
				description: error instanceof Error ? error.message : "Unknown error",
				variant: "error",
			});
		}
	};

	const onConvert = async (opportunity: OpportunityRecord) => {
		setBusy(true);
		try {
			const result = await convertOpportunityToProforma(opportunity.id);
			toast({
				title: result.created ? "Pro-forma created" : "Already converted",
				description:
					"The quote is a draft in Invoices; refine and send it there.",
				variant: "success",
			});
			await refresh();
		} catch (error) {
			toast({
				title: "Could not convert opportunity",
				description: error instanceof Error ? error.message : "Unknown error",
				variant: "error",
			});
		} finally {
			setBusy(false);
		}
	};

	const onSubmit = async () => {
		if (!canWrite) return;
		setBusy(true);
		try {
			if (editing) {
				await updateOpportunity(editing.id, {
					title: form.title,
					value: form.value.trim() ? (parseValue(form.value) ?? 0) : null,
					notes: form.notes,
				});
				toast({ title: "Opportunity updated", variant: "success" });
			} else {
				await createOpportunity({
					clientId: form.clientId,
					stageId: form.stageId || undefined,
					title: form.title,
					value: parseValue(form.value),
					notes: form.notes.trim() ? form.notes : undefined,
				});
				toast({ title: "Opportunity added", variant: "success" });
			}
			setSheetOpen(false);
			await refresh();
		} catch (error) {
			toast({
				title: editing
					? "Could not update opportunity"
					: "Could not add opportunity",
				description: error instanceof Error ? error.message : "Unknown error",
				variant: "error",
			});
		} finally {
			setBusy(false);
		}
	};

	const onArchive = async () => {
		if (!editing) return;
		setBusy(true);
		try {
			await archiveOpportunity(editing.id);
			toast({ title: "Opportunity archived", variant: "success" });
			setSheetOpen(false);
			await refresh();
		} catch (error) {
			toast({
				title: "Could not archive opportunity",
				description: error instanceof Error ? error.message : "Unknown error",
				variant: "error",
			});
		} finally {
			setBusy(false);
		}
	};

	if (capabilitiesPending) {
		return <PanelLoader label="Loading pipeline" />;
	}

	if (!canUsePipeline) {
		return (
			<div className="space-y-5">
				<header className="min-w-0">
					<h1 className="text-2xl font-extrabold tracking-[-0.02em] text-ink">
						Pipeline
					</h1>
					<p className="mt-1 text-sm text-ink-3">
						Follow a customer from first contact to a quote, then an invoice.
					</p>
				</header>
				<PipelineUpgradeNotice />
			</div>
		);
	}

	if (!canRead || boardQuery.isLoading) {
		return <PanelLoader label="Loading pipeline" />;
	}

	return (
		<div className="space-y-5">
			<header className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<h1 className="text-2xl font-extrabold tracking-[-0.02em] text-ink">
						Pipeline
					</h1>
					<p className="mt-1 text-sm text-ink-3">
						Follow a customer from first contact to a quote, then an invoice.
					</p>
				</div>
				<Button
					type="button"
					onClick={openCreate}
					disabled={!canWrite || clients.length === 0 || stages.length === 0}
					title={createDisabledReason}
					className="h-10 rounded-md bg-brand-hi text-sm font-medium text-brand-ink hover:brightness-90 disabled:bg-brand-line disabled:text-ink-3"
				>
					<Plus className="mr-2 h-4 w-4" />
					New opportunity
				</Button>
			</header>

			{readOnly ? (
				<p className="text-xs text-ink-3">
					You have read-only access to this workspace, so the create, move and
					convert controls are disabled.
				</p>
			) : null}

			{clients.length === 0 ? (
				<Callout tone="info" title="Add a client first">
					An opportunity always links to an existing client.{" "}
					<Link
						to="/clients/new"
						className="font-medium text-brand-on-soft underline"
					>
						Add a client
					</Link>{" "}
					to start a pipeline.
				</Callout>
			) : null}

			{boardQuery.isError ? (
				<Callout tone="bad" title="Could not load the pipeline">
					Refresh the page to try again.
				</Callout>
			) : null}

			{stages.length === 0 && !boardQuery.isLoading ? (
				<EmptyState
					icon={<Target />}
					title="No pipeline stages"
					copy="This workspace has no stages yet."
					dashed
				/>
			) : (
				<div className="-mx-1 flex gap-4 overflow-x-auto px-1 pb-2">
					{stages.map((stage) => {
						const cards = opportunitiesByStage.get(stage.id) ?? [];
						return (
							<section
								key={stage.id}
								aria-label={`${stage.name} (${cards.length})`}
								className="flex w-[280px] shrink-0 flex-col rounded-lg border border-rule bg-paper-2"
							>
								<div className="flex items-center justify-between gap-2 border-b border-rule px-3 py-2.5">
									<span className="truncate text-[13px] font-semibold text-ink">
										{stage.name}
									</span>
									<span className="font-num text-[11px] tabular-nums text-ink-3">
										{cards.length}
									</span>
								</div>
								<div className="flex min-h-[120px] flex-col gap-2 p-2">
									{cards.length === 0 ? (
										<p className="px-1 py-6 text-center text-xs text-ink-3">
											No opportunities
										</p>
									) : (
										cards.map((opportunity) => (
											<article
												key={opportunity.id}
												className="rounded-[var(--hm-r-input)] border border-rule bg-paper p-3"
											>
												<div className="flex items-start justify-between gap-2">
													<p className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
														{opportunity.title}
													</p>
													<button
														type="button"
														aria-label={`Edit ${opportunity.title}`}
														onClick={() => openEdit(opportunity)}
														className="grid h-6 w-6 shrink-0 place-items-center rounded text-ink-3 hover:bg-paper-3 hover:text-ink"
													>
														<Pencil className="h-3.5 w-3.5" />
													</button>
												</div>
												<p className="mt-1 truncate text-xs text-ink-3">
													{clientsById.get(opportunity.clientId)?.name ??
														"Unknown client"}
												</p>
												<p className="mt-1 font-num text-sm tabular-nums text-ink">
													{opportunity.value === null
														? "—"
														: formatMoney(
																opportunity.value,
																opportunity.currency,
															)}
												</p>

												<div className="mt-2">
													<Select
														value={opportunity.stageId}
														onValueChange={(value) => {
															void onMove(opportunity, value);
														}}
														disabled={!canWrite}
													>
														<SelectTrigger
															aria-label={`Stage for ${opportunity.title}`}
															title={readOnly ? "Read-only access" : undefined}
															className="h-8 w-full border-rule bg-paper text-xs text-ink"
														>
															<SelectValue />
														</SelectTrigger>
														<SelectContent className="border-rule bg-paper-2 text-ink">
															{stages.map((option) => (
																<SelectItem
																	key={option.id}
																	value={option.id}
																	className="text-xs"
																>
																	{option.name}
																</SelectItem>
															))}
														</SelectContent>
													</Select>
												</div>

												{stage.kind === "won" ? (
													opportunity.convertedInvoiceId ? (
														<Link
															to="/invoices"
															className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-brand-hi hover:underline"
														>
															<CheckCircle2 className="h-3.5 w-3.5" />
															Quote created
														</Link>
													) : (
														<Button
															type="button"
															size="sm"
															disabled={!canWrite || busy}
															title={
																readOnly
																	? "Read-only access"
																	: busy
																		? "Converting…"
																		: undefined
															}
															onClick={() => {
																void onConvert(opportunity);
															}}
															className="mt-2 h-8 w-full bg-brand-hi text-xs font-medium text-brand-ink hover:brightness-90 disabled:bg-brand-line disabled:text-ink-3"
														>
															<ArrowRight className="mr-1.5 h-3.5 w-3.5" />
															Convert to quote
														</Button>
													)
												) : null}
											</article>
										))
									)}
								</div>
							</section>
						);
					})}
				</div>
			)}

			<Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
				<SheetContent
					side="right"
					contentClassName="w-full p-0 md:p-0 sm:max-w-[480px]"
					className="flex h-full min-h-0 flex-col border-rule bg-paper text-ink"
					title={editing ? "Edit opportunity" : "New opportunity"}
				>
					<SheetHeader className="border-b border-rule px-6 py-5 text-left">
						<SheetTitle className="text-lg font-semibold text-ink">
							{editing ? "Edit opportunity" : "New opportunity"}
						</SheetTitle>
						<SheetDescription className="text-sm text-ink-3">
							An opportunity links to a client you already have; it never
							creates a duplicate.
						</SheetDescription>
					</SheetHeader>

					<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
						<div className="space-y-1.5">
							<Label
								htmlFor={`${fieldId}-title`}
								className="text-xs text-ink-3"
							>
								Title *
							</Label>
							<Input
								id={`${fieldId}-title`}
								required
								aria-required="true"
								value={form.title}
								onChange={(event) =>
									setForm((prev) => ({ ...prev, title: event.target.value }))
								}
								className="h-10 rounded-md border-rule bg-paper text-sm text-ink"
								placeholder="e.g. Website redesign"
							/>
						</div>

						<div className="space-y-1.5">
							<Label
								htmlFor={`${fieldId}-client`}
								className="text-xs text-ink-3"
							>
								Client *
							</Label>
							<Select
								value={form.clientId}
								onValueChange={(value) =>
									setForm((prev) => ({ ...prev, clientId: value }))
								}
								disabled={Boolean(editing)}
							>
								<SelectTrigger
									id={`${fieldId}-client`}
									aria-required="true"
									aria-label="Client"
									className="h-10 w-full border-rule bg-paper text-sm text-ink"
								>
									<SelectValue placeholder="Select a client" />
								</SelectTrigger>
								<SelectContent className="border-rule bg-paper-2 text-ink">
									{clients.map((entry) => (
										<SelectItem key={entry.id} value={entry.id}>
											{entry.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>

						<div className="grid gap-4 sm:grid-cols-2">
							<div className="space-y-1.5">
								<Label
									htmlFor={`${fieldId}-stage`}
									className="text-xs text-ink-3"
								>
									Stage
								</Label>
								<Select
									value={form.stageId}
									onValueChange={(value) =>
										setForm((prev) => ({ ...prev, stageId: value }))
									}
								>
									<SelectTrigger
										id={`${fieldId}-stage`}
										aria-label="Stage"
										className="h-10 w-full border-rule bg-paper text-sm text-ink"
									>
										<SelectValue />
									</SelectTrigger>
									<SelectContent className="border-rule bg-paper-2 text-ink">
										{stages.map((stage) => (
											<SelectItem key={stage.id} value={stage.id}>
												{stage.name}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</div>
							<div className="space-y-1.5">
								<Label
									htmlFor={`${fieldId}-value`}
									className="text-xs text-ink-3"
								>
									Expected value
								</Label>
								<Input
									id={`${fieldId}-value`}
									inputMode="decimal"
									value={form.value}
									onChange={(event) =>
										setForm((prev) => ({ ...prev, value: event.target.value }))
									}
									className="h-10 rounded-md border-rule bg-paper text-sm text-ink"
									placeholder="Optional"
								/>
							</div>
						</div>

						<div className="space-y-1.5">
							<Label
								htmlFor={`${fieldId}-notes`}
								className="text-xs text-ink-3"
							>
								Notes
							</Label>
							<Textarea
								id={`${fieldId}-notes`}
								value={form.notes}
								onChange={(event) =>
									setForm((prev) => ({ ...prev, notes: event.target.value }))
								}
								className="min-h-[80px] rounded-md border-rule bg-paper text-sm text-ink"
								placeholder="Optional"
							/>
						</div>
					</div>

					<div className="mt-auto flex items-center justify-between gap-3 border-t border-rule px-6 py-4">
						{editing ? (
							<Button
								type="button"
								variant="outline"
								disabled={busy}
								onClick={() => {
									void onArchive();
								}}
								className="h-10 rounded-md border-rule bg-transparent text-sm font-medium text-ink-2 hover:bg-paper-3 hover:text-ink"
							>
								<Archive className="mr-2 h-4 w-4" />
								Archive
							</Button>
						) : (
							<span />
						)}
						<div className="flex items-center gap-3">
							<Button
								type="button"
								variant="outline"
								onClick={() => setSheetOpen(false)}
								className="h-10 rounded-md border-rule bg-transparent text-sm font-medium text-ink-2 hover:bg-paper-3 hover:text-ink"
							>
								Cancel
							</Button>
							<Button
								type="button"
								disabled={
									busy ||
									!canWrite ||
									form.title.trim().length < 2 ||
									(!editing && !form.clientId)
								}
								onClick={() => {
									void onSubmit();
								}}
								className="h-10 rounded-md bg-brand-hi text-sm font-medium text-brand-ink hover:brightness-90 disabled:bg-brand-line disabled:text-ink-3"
							>
								{busy
									? "Saving..."
									: editing
										? "Save changes"
										: "Add opportunity"}
							</Button>
						</div>
					</div>
				</SheetContent>
			</Sheet>
		</div>
	);
}
