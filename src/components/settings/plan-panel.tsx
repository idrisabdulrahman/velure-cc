import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";
import { StatusPill } from "#/components/redesign/status-pill";
import { Button } from "#/components/ui/button";
import { toast } from "#/components/ui/use-toast";
import {
	DAY_MS,
	PLAN_CATALOG,
	type PlanPeriod,
	type PurchasablePlanId,
	resolvePlanId,
	TRIAL_INVOICE_CAP,
} from "#/lib/entitlement";
import { useEntitlement } from "#/lib/use-entitlement";

/** Renewals are offered (and reminded about) this close to `paid_until`. */
const RENEWAL_WINDOW_MS = 7 * DAY_MS;

/** Honest, enforced differences only; no unbuilt capability is named. */
const PLAN_BLURB: Record<PurchasablePlanId, string> = {
	starter: "Delivery — the invoice email and its public link.",
	pro: "Everything in Starter, plus member invitations (team roles).",
};

function naira(value: number) {
	return `₦${new Intl.NumberFormat("en-NG").format(value)}`;
}

function formatDate(value: string | null) {
	if (!value) return null;
	const ms = Date.parse(value);
	if (!Number.isFinite(ms)) return null;
	return new Intl.DateTimeFormat("en-NG", {
		day: "numeric",
		month: "short",
		year: "numeric",
	}).format(new Date(ms));
}

/**
 * Settings › General › Plan & team — the Plan section content (the page wraps
 * it in a `SettingsSection`; the section header lives there). Shows the real
 * entitlement state instead of the old decorative "Free Plan" pill, and opens a
 * one-time Bachs NGN checkout for either purchasable tier (Starter or Pro),
 * monthly or annually. Amounts come from the shared catalog, so the panel and
 * checkout cannot drift.
 */
export function PlanPanel() {
	const {
		status,
		trialDaysRemaining,
		entitlement,
		readOnlyReason,
		isPending,
		isError,
		refetch,
	} = useEntitlement();
	const [opening, setOpening] = useState(false);
	const [plan, setPlan] = useState<PurchasablePlanId>("pro");
	const [period, setPeriod] = useState<PlanPeriod>("monthly");

	// Returning from the Bachs checkout: fulfilment arrives by webhook, which
	// can land a moment after the redirect, so re-read now and once more shortly
	// after instead of showing the pre-purchase state for the cache lifetime.
	// Then drop the marker so a later remount does not refetch again.
	useEffect(() => {
		if (typeof window === "undefined") return;
		const url = new URL(window.location.href);
		if (url.searchParams.get("billing") !== "return") return;
		void refetch();
		const timer = window.setTimeout(() => {
			void refetch();
			url.searchParams.delete("billing");
			window.history.replaceState(null, "", url.toString());
		}, 4_000);
		return () => window.clearTimeout(timer);
	}, [refetch]);

	// The tier to name in the panel. `status` is already the effective status, so
	// a lapsed trial or paid period resolves to Free (never to its stored plan).
	const planId =
		entitlement && status
			? resolvePlanId({ status, plan: entitlement.plan })
			: null;
	const tierLabel =
		planId === "internal"
			? "Internal"
			: planId === "pro"
				? "Pro"
				: planId === "starter"
					? "Starter"
					: "Free";
	const trialEnds = formatDate(entitlement?.trialEndsAt ?? null);
	const paidUntil = formatDate(entitlement?.paidUntil ?? null);
	const paidUntilMs = entitlement?.paidUntil
		? Date.parse(entitlement.paidUntil)
		: Number.NaN;
	// A loaded but missing row means this account owns no workspace, so there
	// is nothing to credit. Hide the purchase action rather than charging for
	// an account the entitlement guard never reads.
	const hasAccount = status !== null;
	// Renewing early would start a fresh period and forfeit the days already
	// paid for (fulfilment does not stack), so an active plan only offers the
	// button inside the renewal window, matching the reminder email.
	const withinRenewalWindow =
		status === "active" &&
		Number.isFinite(paidUntilMs) &&
		paidUntilMs - Date.now() <= RENEWAL_WINDOW_MS;
	const canPurchase = hasAccount && !isError && status !== "internal";
	const showPurchase =
		canPurchase && !isPending && (status !== "active" || withinRenewalWindow);

	const usedInvoices =
		typeof entitlement?.issuedInvoiceCount === "number"
			? entitlement.issuedInvoiceCount
			: null;
	const usagePercent =
		usedInvoices === null
			? 0
			: Math.min(100, Math.round((usedInvoices / TRIAL_INVOICE_CAP) * 100));

	const selected = PLAN_CATALOG[plan];
	const amount = period === "annual" ? selected.annual : selected.monthly;
	const renewing = status === "active" && planId === plan;
	const actionLabel = `${renewing ? "Renew" : "Upgrade"} — ${naira(amount)}${
		period === "monthly" ? "/month" : "/year"
	}`;

	const startCheckout = async () => {
		if (opening) return;
		setOpening(true);
		try {
			const response = await fetch("/api/billing/checkout", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ plan, period }),
			});
			const body = (await response.json().catch(() => null)) as {
				url?: string;
				error?: string;
			} | null;
			if (!response.ok || !body?.url)
				throw new Error(body?.error ?? "Could not open checkout.");
			window.location.href = body.url;
		} catch (error) {
			toast({
				title: "Checkout unavailable",
				description:
					error instanceof Error ? error.message : "Try again in a moment.",
				variant: "destructive",
			});
			setOpening(false);
		}
	};

	// Status-row headline next to the pill.
	const statusTitle = isPending
		? "Checking…"
		: isError
			? "Unavailable"
			: status === null
				? "No workspace"
				: status === "internal"
					? "Internal access"
					: status === "active"
						? `${tierLabel} plan`
						: status === "trial"
							? trialDaysRemaining === 1
								? "1 day left"
								: `${trialDaysRemaining} days left`
							: "Read-only";
	const statusSub = isPending
		? "Reading your plan"
		: isError
			? "We could not read your plan just now."
			: status === null
				? "You do not own a workspace yet."
				: status === "internal"
					? "Nothing is billed."
					: status === "active"
						? paidUntil
							? `Active until ${paidUntil}`
							: `Billed as ${planId}.`
						: status === "trial"
							? trialEnds
								? `Ends ${trialEnds}`
								: "14-day trial"
							: "Editing is paused.";

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-wrap items-center justify-between gap-5">
				<div className="flex items-center gap-3.5">
					{isPending ? (
						<StatusPill tone="mute">Loading</StatusPill>
					) : isError ? (
						<StatusPill tone="warn">Unavailable</StatusPill>
					) : status === null ? (
						<StatusPill tone="mute">No workspace</StatusPill>
					) : status === "internal" ? (
						<StatusPill tone="ok">Internal</StatusPill>
					) : status === "active" ? (
						<StatusPill tone="ok">{tierLabel}</StatusPill>
					) : status === "trial" ? (
						<StatusPill tone="info">Free trial</StatusPill>
					) : (
						<StatusPill tone="warn">Free</StatusPill>
					)}
					<div className="min-w-0">
						<p className="text-[15px] font-semibold text-ink">{statusTitle}</p>
						<p className="mt-0.5 text-xs text-ink-3">{statusSub}</p>
					</div>
				</div>
				{status === "trial" ? (
					<div className="min-w-[200px] max-w-[320px] flex-1">
						<div className="mb-2 flex justify-between text-xs text-ink-3">
							<span>Trial invoices</span>
							<span className="font-num tabular-nums">
								{usedInvoices === null
									? `0 of ${TRIAL_INVOICE_CAP}`
									: `${usedInvoices} of ${TRIAL_INVOICE_CAP}`}{" "}
								used
							</span>
						</div>
						<div className="h-1.5 overflow-hidden rounded-full bg-rule">
							<div
								className="h-full rounded-full bg-brand"
								style={{ width: `${usagePercent}%` }}
							/>
						</div>
					</div>
				) : null}
			</div>

			{isError ? (
				<p className="text-xs leading-5 text-ink-3">
					We could not read your plan just now.{" "}
					<button
						type="button"
						onClick={() => void refetch()}
						className="font-medium text-ink underline underline-offset-2"
					>
						Retry
					</button>
					.
				</p>
			) : status === "internal" ? (
				<p className="text-[13px] leading-5 text-ink-3">
					Always-on access for this account. Nothing is billed.
				</p>
			) : status === "active" ? (
				<p className="text-[13px] leading-5 text-ink-3">
					{planId === "pro" ? (
						<>Pro is active{paidUntil ? ` until ${paidUntil}` : ""}.</>
					) : planId === "starter" ? (
						<>
							Starter is active{paidUntil ? ` until ${paidUntil}` : ""}.
							Inviting members is part of Pro.
						</>
					) : (
						"This account has a paid period but no recognised plan, so only Free features are enabled."
					)}{" "}
					This is a one-time payment with no auto-renew; we email you before it
					lapses.
					{planId !== "free" && withinRenewalWindow
						? " Renewing starts a new period from purchase — unused days are not carried over."
						: ""}
				</p>
			) : status === "expired" ? (
				<p className="text-[13px] leading-5 text-ink-3">
					{readOnlyReason === "invoice_limit"
						? `You have used all ${TRIAL_INVOICE_CAP} trial invoices, so editing is paused.`
						: readOnlyReason === "plan_ended"
							? "Your paid period ended, so editing is paused."
							: "Your free trial ended, so editing is paused."}{" "}
					Automatic reminders and recurring drafts are paused too. Reading,
					exports, and workspace switching still work. Upgrade to resume.
				</p>
			) : status === "trial" ? (
				<p className="text-[13px] leading-5 text-ink-3">
					Create, preview and issue up to {TRIAL_INVOICE_CAP} invoices during
					the trial. After that, the workspace becomes read-only.
				</p>
			) : (
				<p className="text-[13px] leading-5 text-ink-3">
					{isPending
						? "Checking your plan status…"
						: "You do not own a workspace yet. Create one to begin the 14-day trial."}
				</p>
			)}

			{showPurchase ? (
				<div className="flex flex-col gap-4">
					<div className="grid gap-3 sm:grid-cols-2">
						{(["starter", "pro"] as const).map((option) => {
							const definition = PLAN_CATALOG[option];
							const active = plan === option;
							return (
								<button
									key={option}
									type="button"
									onClick={() => setPlan(option)}
									aria-pressed={active}
									disabled={opening}
									className={`flex min-w-0 items-start gap-3 rounded-md border px-4 py-3.5 text-left transition-colors ${
										active
											? "border-brand bg-brand-soft"
											: "border-rule bg-paper hover:border-ink-3/50"
									}`}
								>
									<span
										aria-hidden="true"
										className={`mt-0.5 grid size-[18px] flex-none place-items-center rounded-full border-[1.5px] ${
											active ? "border-brand bg-brand" : "border-ink-3"
										}`}
									>
										{active ? (
											<span className="size-1.5 rounded-full bg-brand-ink" />
										) : null}
									</span>
									<span className="min-w-0">
										<span className="flex items-baseline gap-2">
											<span className="text-sm font-semibold text-ink">
												{definition.id === "pro" ? "Pro" : "Starter"}
											</span>
											<span className="font-num text-sm text-ink-2 tabular-nums">
												{naira(definition.monthly)}
												<span className="text-ink-3">/month</span>
											</span>
										</span>
									</span>
								</button>
							);
						})}
					</div>
					<p className="text-[13px] text-ink-3">{PLAN_BLURB[plan]}</p>

					<div className="inline-flex w-fit gap-1 rounded-md border border-rule bg-paper-2 p-1">
						{(["monthly", "annual"] as const).map((option) => {
							const active = period === option;
							return (
								<button
									key={option}
									type="button"
									onClick={() => setPeriod(option)}
									aria-pressed={active}
									disabled={opening}
									className={`inline-flex h-9 items-center rounded-[var(--hm-r-btn)] px-4 text-sm font-medium transition-colors ${
										active
											? "bg-paper text-ink shadow-[0_0_0_1px_var(--hm-rule)]"
											: "text-ink-2 hover:text-ink"
									}`}
								>
									{option === "monthly" ? (
										"Monthly"
									) : (
										<>
											Annual
											<span className="ml-2 text-[11px] font-semibold text-brand-on-soft">
												Save {selected.savingPercent}%
											</span>
										</>
									)}
								</button>
							);
						})}
					</div>

					<div className="flex flex-wrap items-end justify-between gap-4 border-t border-rule pt-5">
						<div className="min-w-0">
							<p className="text-[15px] font-semibold text-ink">
								{naira(amount)}{" "}
								<span className="font-normal text-ink-2">
									{period === "annual"
										? `per year (${naira(selected.annualMonthly)}/month equivalent, saving ${selected.savingPercent}%).`
										: "per month, billed monthly."}
								</span>
							</p>
							<p className="mt-1 text-xs text-ink-3">
								One-time payment, no auto-renew. Card or bank transfer.
							</p>
						</div>
						<Button
							type="button"
							onClick={startCheckout}
							disabled={opening}
							className="h-11 rounded-[var(--hm-r-btn)]"
						>
							{opening ? "Opening checkout…" : actionLabel}
							<ArrowRight className="ml-1 h-4 w-4" aria-hidden="true" />
						</Button>
					</div>
				</div>
			) : null}
		</div>
	);
}
