import { useEffect, useState } from "react";
import { Panel } from "#/components/redesign/panel";
import { Switch } from "#/components/ui/switch";
import { toast } from "#/components/ui/use-toast";

/**
 * M5 — the workspace AI drafting opt-in toggle.
 *
 * Off by default and reversible. The API is the authority: it resolves the
 * workspace owner from the verified session, so a member sees the state but the
 * switch is disabled. The panel makes no provider call.
 */
type OptInState = {
	enabled: boolean;
	owner: boolean;
	planAllowed: boolean;
};

type OptInResponse = { ok: boolean } & Partial<OptInState> & { error?: string };

export function AiDraftingSettingsPanel() {
	const [state, setState] = useState<OptInState | null>(null);
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string>();

	useEffect(() => {
		let active = true;
		fetch("/api/ai/opt-in")
			.then(async (response) =>
				response.ok ? ((await response.json()) as OptInResponse) : null,
			)
			.then((data) => {
				if (!active) return;
				if (data?.ok) {
					setState({
						enabled: data.enabled === true,
						owner: data.owner === true,
						planAllowed: data.planAllowed === true,
					});
				} else {
					setError("Could not load AI drafting settings.");
				}
			})
			.catch(() => {
				if (active) setError("Could not load AI drafting settings.");
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, []);

	const toggle = async (enabled: boolean) => {
		setSaving(true);
		setError(undefined);
		try {
			const response = await fetch("/api/ai/opt-in", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ enabled }),
			});
			const data = (await response.json()) as OptInResponse;
			if (!response.ok || !data.ok) {
				setError(data.error ?? "Could not change AI drafting.");
				return;
			}
			setState((current) =>
				current ? { ...current, enabled: data.enabled === true } : current,
			);
			toast({
				title: enabled ? "AI drafting on" : "AI drafting off",
				variant: "success",
			});
		} catch {
			setError("Could not change AI drafting.");
		} finally {
			setSaving(false);
		}
	};

	return (
		<Panel
			title="AI drafting"
			sub="Draft line items with AI. Off by default; drafts only; always reversible."
		>
			{loading ? (
				<p className="text-sm text-ink-3">Loading...</p>
			) : state ? (
				<div className="grid gap-3">
					<div className="flex items-start justify-between gap-4">
						<div className="min-w-0">
							<p className="text-sm font-medium text-ink">
								Draft line items with AI
							</p>
							<p className="mt-1 text-sm text-ink-3">
								AI proposes line items and unit prices on a draft. Every
								suggestion is labelled and can be undone individually. AI never
								changes a document that has been issued.
							</p>
						</div>
						<Switch
							checked={state.enabled}
							disabled={!state.owner || saving}
							onCheckedChange={(value) => {
								void toggle(value);
							}}
							aria-label="Draft line items with AI"
						/>
					</div>
					{!state.owner ? (
						<p className="text-xs text-ink-3">
							Only the workspace owner can change this.
						</p>
					) : null}
					{state.owner && !state.planAllowed ? (
						<p className="text-xs text-warn">
							AI drafting is a Pro capability. You can opt in now; suggestions
							are refused until the plan includes it.
						</p>
					) : null}
					{error ? (
						<p role="alert" className="text-xs text-danger">
							{error}
						</p>
					) : null}
				</div>
			) : (
				<p role="alert" className="text-sm text-danger">
					{error ?? "Could not load AI drafting settings."}
				</p>
			)}
		</Panel>
	);
}
