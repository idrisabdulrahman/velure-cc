import { useEffect, useState } from "react";
import { Button } from "#/components/ui/button";
import { Icons } from "#/components/ui/icons";
import { Textarea } from "#/components/ui/textarea";
import { formatMoney } from "#/features/invoices/format";
import type { AiDraftSuggestion } from "#/server/ai/drafting";

/**
 * M5 — the "Draft with AI" affordance for the invoice builder.
 *
 * Rendered ONLY when the workspace owner has opted in (`workspace.aiDraftingOptIn`),
 * so an opted-out workspace shows the plain builder unchanged. Each suggestion
 * is labelled with its provenance (AI, provider, model, when) and applied
 * individually; every applied suggestion can be undone. Nothing is applied
 * silently. The component proposes line-item inputs only — the deterministic
 * tax engine computes every amount from the builder's state on save.
 */
export type AiDraftPanelProps = {
	currency: string;
	customerName?: string;
	/** The persisted draft id, or null when the draft has no row yet. */
	getInvoiceId: () => string | null;
	/** Persist the current draft and return its id (null when it cannot be saved). */
	ensureDraftSaved: () => Promise<string | null>;
	onApply: (suggestion: AiDraftSuggestion) => void;
	onUndo: (suggestionId: string) => void;
	/** Whether the workspace has already opted in (mirrors workspace settings). */
	initialOptIn?: boolean;
};

type DraftResponse =
	| {
			ok: true;
			provider: string;
			model: string;
			generatedAt: string;
			suggestions: AiDraftSuggestion[];
	  }
	| { ok: false; code?: string; error?: string };

function formatProvenanceTime(value: string): string {
	const ms = Date.parse(value);
	if (!Number.isFinite(ms)) return "";
	return new Intl.DateTimeFormat("en-NG", {
		hour: "2-digit",
		minute: "2-digit",
	}).format(new Date(ms));
}

export function AiDraftPanel({
	currency,
	customerName,
	getInvoiceId,
	ensureDraftSaved,
	onApply,
	onUndo,
	initialOptIn = true,
}: AiDraftPanelProps) {
	const [open, setOpen] = useState(false);
	const [prompt, setPrompt] = useState("");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string>();
	const [notice, setNotice] = useState<string>();
	const [suggestions, setSuggestions] = useState<AiDraftSuggestion[]>([]);
	const [applied, setApplied] = useState<Set<string>>(new Set());
	// Opt-in state is resolved lazily: an opted-out Pro owner sees a one-click
	// "Turn on" row here instead of having to find Settings, and a workspace
	// whose plan does not include AI drafting sees nothing.
	const [gate, setGate] = useState<
		"loading" | "enabled" | "disabled" | "unavailable"
	>(initialOptIn ? "enabled" : "loading");
	const [owner, setOwner] = useState(false);
	const [enabling, setEnabling] = useState(false);

	useEffect(() => {
		if (initialOptIn) return;
		let active = true;
		fetch("/api/ai/opt-in", { credentials: "include" })
			.then(async (response) =>
				response.ok
					? ((await response.json()) as {
							ok?: boolean;
							enabled?: boolean;
							owner?: boolean;
							planAllowed?: boolean;
						})
					: null,
			)
			.then((data) => {
				if (!active) return;
				if (!data?.ok || data.planAllowed !== true) {
					setGate("unavailable");
					return;
				}
				setOwner(data.owner === true);
				setGate(data.enabled === true ? "enabled" : "disabled");
			})
			.catch(() => {
				if (active) setGate("unavailable");
			});
		return () => {
			active = false;
		};
	}, [initialOptIn]);

	const enable = async () => {
		setEnabling(true);
		setError(undefined);
		try {
			const response = await fetch("/api/ai/opt-in", {
				method: "POST",
				credentials: "include",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ enabled: true }),
			});
			const data = (await response.json()) as { ok?: boolean; error?: string };
			if (response.ok && data.ok) {
				setGate("enabled");
			} else {
				setError(data.error ?? "Could not turn on AI drafting.");
			}
		} catch {
			setError("Could not turn on AI drafting.");
		} finally {
			setEnabling(false);
		}
	};

	const submit = async () => {
		const instruction = prompt.trim();
		if (instruction.length < 3) {
			setError("Describe what to draft, in a few words.");
			return;
		}
		setPending(true);
		setError(undefined);
		setNotice(undefined);
		try {
			const invoiceId = getInvoiceId() ?? (await ensureDraftSaved());
			if (!invoiceId) {
				setError("Add a detail and save the draft before drafting with AI.");
				return;
			}
			const response = await fetch("/api/ai/draft", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ invoiceId, prompt: instruction }),
			});
			const data = (await response.json()) as DraftResponse;
			if (!data.ok) {
				setSuggestions([]);
				setError(data.error ?? "AI drafting is unavailable right now.");
				return;
			}
			if (!response.ok) {
				setSuggestions([]);
				setError("AI drafting is unavailable right now.");
				return;
			}
			if (data.suggestions.length === 0) {
				setSuggestions([]);
				setNotice("No usable suggestions came back. Try rephrasing.");
				return;
			}
			setSuggestions(data.suggestions);
		} catch {
			setSuggestions([]);
			setError("AI drafting is unavailable right now.");
		} finally {
			setPending(false);
		}
	};

	const apply = (suggestion: AiDraftSuggestion) => {
		onApply(suggestion);
		setApplied((current) => new Set(current).add(suggestion.id));
	};

	const undo = (suggestion: AiDraftSuggestion) => {
		onUndo(suggestion.id);
		setApplied((current) => {
			const next = new Set(current);
			next.delete(suggestion.id);
			return next;
		});
	};

	if (gate === "loading" || gate === "unavailable") return null;

	if (gate === "disabled") {
		return (
			<div className="mb-3 rounded-md border border-rule bg-paper-2 px-3 py-2.5">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex items-center gap-2 text-[13px] text-ink-2">
						<Icons.AI className="h-4 w-4 text-info" aria-hidden />
						Draft with AI
						<span className="text-[11px] text-ink-3">Pro · optional</span>
					</div>
					{owner ? (
						<Button
							type="button"
							onClick={() => void enable()}
							disabled={enabling}
							className="h-8 rounded-md bg-brand-hi px-3 text-[13px] font-medium text-brand-ink hover:brightness-90 disabled:opacity-50"
						>
							{enabling ? "Turning on..." : "Turn on"}
						</Button>
					) : (
						<span className="text-[11px] text-ink-3">
							Only the workspace owner can enable AI drafting.
						</span>
					)}
				</div>
				{error ? (
					<p role="alert" className="mt-2 text-[12px] text-danger">
						{error}
					</p>
				) : null}
			</div>
		);
	}

	return (
		<div className="mb-3 rounded-md border border-rule bg-paper-2 px-3 py-2.5">
			<div className="flex items-center justify-between gap-3">
				<button
					type="button"
					onClick={() => setOpen((value) => !value)}
					aria-expanded={open}
					className="inline-flex items-center gap-2 text-[13px] text-ink-2 transition-colors hover:text-brand-hi"
				>
					<Icons.AI className="h-4 w-4 text-info" aria-hidden />
					Draft with AI
					<span className="text-[11px] text-ink-3">
						AI suggestions · drafts only
					</span>
				</button>
			</div>

			{open ? (
				<div className="mt-3 grid gap-3">
					<div className="grid gap-1.5">
						<span className="text-[12px] text-ink-3">
							What should the line items cover?
						</span>
						<Textarea
							value={prompt}
							onChange={(event) => setPrompt(event.target.value)}
							maxLength={1000}
							rows={2}
							placeholder="e.g. two days of consulting and a year of hosting"
							aria-label="What should the line items cover?"
							disabled={pending}
							className="border-rule bg-paper text-[13px] text-ink"
						/>
					</div>
					<div className="flex items-center gap-2">
						<Button
							type="button"
							onClick={() => void submit()}
							disabled={pending}
							className="h-8 rounded-md bg-brand-hi px-3 text-[13px] font-medium text-brand-ink hover:brightness-90 disabled:opacity-50"
						>
							{pending ? "Drafting..." : "Suggest line items"}
						</Button>
						{suggestions.length > 0 ? (
							<Button
								type="button"
								variant="outline"
								onClick={() => {
									setSuggestions([]);
									setNotice(undefined);
								}}
								className="h-8 rounded-md border-rule bg-transparent px-3 text-[13px] text-ink-2 hover:bg-paper-3"
							>
								Clear
							</Button>
						) : null}
					</div>

					{error ? (
						<p role="alert" className="text-[12px] text-danger">
							{error}
						</p>
					) : null}
					{notice ? (
						<p role="status" className="text-[12px] text-ink-3">
							{notice}
						</p>
					) : null}

					{suggestions.length > 0 ? (
						<ul className="grid gap-2">
							{suggestions.map((suggestion) => {
								const isApplied = applied.has(suggestion.id);
								const when = formatProvenanceTime(
									suggestion.provenance.generatedAt,
								);
								return (
									<li
										key={suggestion.id}
										className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rule bg-paper px-3 py-2"
									>
										<div className="min-w-0">
											<p className="truncate text-[13px] text-ink">
												{suggestion.name}
											</p>
											<p className="mt-0.5 text-[11px] text-ink-3">
												{suggestion.quantity}
												{suggestion.unit ? ` ${suggestion.unit}` : ""} ×{" "}
												{formatMoney(suggestion.price, currency)}
												{" · "}
												<span className="text-info">
													AI · {suggestion.provenance.provider} ·{" "}
													{suggestion.provenance.model}
													{when ? ` · ${when}` : ""}
												</span>
											</p>
										</div>
										{isApplied ? (
											<Button
												type="button"
												variant="outline"
												onClick={() => undo(suggestion)}
												className="h-7 rounded-md border-rule bg-transparent px-2 text-[12px] text-ink-2 hover:bg-paper-3"
											>
												Undo
											</Button>
										) : (
											<Button
												type="button"
												onClick={() => apply(suggestion)}
												className="h-7 rounded-md bg-brand-hi px-2 text-[12px] font-medium text-brand-ink hover:brightness-90"
											>
												Add line
											</Button>
										)}
									</li>
								);
							})}
						</ul>
					) : null}

					<p className="text-[11px] text-ink-3">
						{customerName?.trim()
							? `Only this draft's content (including the customer name) is sent. `
							: "Only this draft's content is sent. "}
						AI never sets totals, tax or numbering; the tax engine computes
						every amount on save.
					</p>
				</div>
			) : null}
		</div>
	);
}
