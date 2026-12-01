import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";
import { StatusPill } from "#/components/redesign/status-pill";
import { Button } from "#/components/ui/button";
import { toast } from "#/components/ui/use-toast";
import { DAY_MS, TRIAL_INVOICE_CAP } from "#/lib/entitlement";
import { useEntitlement } from "#/lib/use-entitlement";

const MONTHLY_NGN = 12_000;
const ANNUAL_NGN = 115_200;
/** Renewals are offered (and reminded about) this close to `paid_until`. */
const RENEWAL_WINDOW_MS = 7 * DAY_MS;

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

type BillingPeriod = "annual" | "monthly";

/**
 * The Account info → Plan card. Shows the real entitlement state instead of the
 * old decorative "Free Plan" pill, and opens a one-time Bachs NGN checkout.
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
	const [period, setPeriod] = useState<BillingPeriod>("annual");
	const [opening, setOpening] = useState(false);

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
	const actionLabel =
		status === "active"
			? `Renew — ${naira(period === "annual" ? ANNUAL_NGN : MONTHLY_NGN)}`
			: `Upgrade — ${period === "annual" ? `${naira(ANNUAL_NGN)}/year` : `${naira(MONTHLY_NGN)}/month`}`;

	const startCheckout = async () => {
		if (opening) return;
		setOpening(true);
		try {
			const response = await fetch("/api/billing/checkout", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ period }),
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

	return (
		<div className="rounded-md border border-rule bg-paper-2 px-4 py-3">
			<p className="text-xs text-ink-3">Plan</p>
			<div className="mt-2 flex items-center justify-between gap-3">
				{isPending ? (
					<StatusPill tone="mute">Loading</StatusPill>
				) : isError ? (
					<StatusPill tone="warn">Unavailable</StatusPill>
				) : status === null ? (
					<StatusPill tone="mute">No workspace</StatusPill>
				) : status === "internal" ? (
					<StatusPill tone="ok">Internal</StatusPill>
				) : status === "active" ? (
					<StatusPill tone="ok">Pro</StatusPill>
				) : status === "trial" ? (
					<StatusPill tone="info">Trial</StatusPill>
				) : (
					<StatusPill tone="warn">Read-only</StatusPill>
				)}
				{showPurchase ? (
					<fieldset
						className="flex items-center gap-1 rounded-full border border-rule bg-paper p-0.5"
						aria-label="Billing period"
					>
						<button
							type="button"
							aria-pressed={period === "annual"}
							onClick={() => setPeriod("annual")}
							className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
								period === "annual"
									? "bg-ink text-white"
									: "text-ink-3 hover:text-ink"
							}`}
						>
							Annual
						</button>
						<button
							type="button"
							aria-pressed={period === "monthly"}
							onClick={() => setPeriod("monthly")}
							className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
								period === "monthly"
									? "bg-ink text-white"
									: "text-ink-3 hover:text-ink"
							}`}
						>
							Monthly
						</button>
					</fieldset>
				) : null}
			</div>

			{isError ? (
				<p className="mt-2 text-xs leading-5 text-ink-3">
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
				<p className="mt-2 text-xs leading-5 text-ink-3">
					Always-on access for this account. Nothing is billed.
				</p>
			) : status === "active" ? (
				<p className="mt-2 text-xs leading-5 text-ink-3">
					Pro is active{paidUntil ? ` until ${paidUntil}` : ""}. This is a
					one-time payment with no auto-renew; we email you before it lapses.
					{withinRenewalWindow
						? " Renewing starts a new period from purchase — unused days are not carried over."
						: ""}
				</p>
			) : status === "expired" ? (
				<p className="mt-2 text-xs leading-5 text-ink-3">
					{readOnlyReason === "invoice_limit"
						? `You have used all ${TRIAL_INVOICE_CAP} trial invoices, so editing is paused. Reading, exports, and workspace switching still work. Upgrade to resume editing.`
						: "Your free trial ended, so editing is paused. Reading, exports, and workspace switching still work. Upgrade to resume editing."}
				</p>
			) : status === "trial" ? (
				<p className="mt-2 text-xs leading-5 text-ink-3">
					Pro trial:{" "}
					<span className="font-medium text-ink">
						{trialDaysRemaining === 1
							? "1 day left"
							: `${trialDaysRemaining} days left`}
					</span>
					{trialEnds ? ` (ends ${trialEnds})` : ""}. Up to {TRIAL_INVOICE_CAP}{" "}
					invoices included, after which the workspace becomes read-only.
				</p>
			) : (
				<p className="mt-2 text-xs leading-5 text-ink-3">
					{isPending
						? "Checking your plan status…"
						: "You do not own a workspace yet. Create one to begin the 14-day trial."}
				</p>
			)}

			{showPurchase ? (
				<Button
					type="button"
					onClick={startCheckout}
					disabled={opening}
					className="mt-3 h-9 w-full rounded-md text-xs"
				>
					{opening ? "Opening checkout…" : actionLabel}
					<ArrowRight className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
				</Button>
			) : null}
			{showPurchase ? (
				<p className="mt-2 text-[11px] leading-4 text-ink-3">
					{period === "annual"
						? `Billed once a year (${naira(ANNUAL_NGN)}). Card or bank transfer.`
						: `Billed once a month (${naira(MONTHLY_NGN)}). Card or bank transfer.`}{" "}
					No auto-renew.
				</p>
			) : null}
		</div>
	);
}
