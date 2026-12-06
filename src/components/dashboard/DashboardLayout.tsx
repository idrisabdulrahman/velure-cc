import { useQuery } from "@tanstack/react-query";
import {
	Outlet,
	useLinkProps,
	useLocation,
	useNavigate,
} from "@tanstack/react-router";
import { useReducedMotion } from "framer-motion";
import type { LucideIcon } from "lucide-react";
import {
	BellRing,
	Blocks,
	Building2,
	ChartNoAxesCombined,
	Check,
	ChevronsUpDown,
	FileText,
	LayoutGrid,
	Menu,
	ReceiptText,
	Repeat2,
	Scale,
	Search,
	Settings,
	ShieldCheck,
	Target,
	Users,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { InvoiclySymbol } from "#/components/brand/invoicly-symbol";
import { AccountTrialBanner } from "#/components/dashboard/account-trial-banner";
import { PlanBadge } from "#/components/dashboard/plan-badge";
import { ProfileDropdown } from "#/components/dashboard/profile-dropdown";
import { CommandPalette } from "#/components/global-search/command-palette";
import { RouteTransition } from "#/components/navigation/RouteTransition";
import { GuidedFlows } from "#/components/onboarding/guided-flows";
import { OnboardingTour } from "#/components/onboarding/onboarding-tour";
import { useLenis } from "#/components/scroll/use-lenis";
import { TextSizeToggle } from "#/components/text-size/text-size-toggle";
import { ThemeToggle } from "#/components/theme/theme-toggle";
import { AppLoader } from "#/components/ui/app-loader";
import { Button } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Spinner } from "#/components/ui/spinner";
import { toast } from "#/components/ui/use-toast";
import { authClient } from "#/lib/auth-client";
import { useDashboardAuth, useWorkspaceActions } from "#/lib/auth-hook";
import { verificationCallbackURL } from "#/lib/auth-redirect";
import { useSupabaseSession } from "#/lib/supabase-session";
import { useMinWidth } from "#/lib/use-min-width";
import { listClients } from "#/server/data/clients";
import {
	type InvoiceListArgs,
	listSummary as listInvoiceSummary,
} from "#/server/data/invoices";
import { listProducts } from "#/server/data/products";
import { getCollectionOverview } from "#/server/data/reminders";

const matchesPathSegment = (pathname: string, path: string) =>
	pathname === path || pathname.startsWith(`${path}/`);

const pendingBusinessNameKey = "invoicly.pending-business-name";

// Same default filter shapes the pages use, so the layout's count queries
// share the pages' React Query cache instead of fetching twice.
const defaultInvoiceArgs: InvoiceListArgs = {
	q: "",
	status: "all",
	type: "all",
	documentType: "all",
	customer: undefined,
	dueDateFrom: undefined,
	dueDateTo: undefined,
};

type InvoiceTypeItem = {
	to: "/invoices";
	icon: LucideIcon;
	match: (pathname: string) => boolean;
	label: string;
	description: string;
};

const invoiceTypeItems: InvoiceTypeItem[] = [
	{
		to: "/invoices",
		icon: FileText,
		match: (pathname: string) =>
			matchesPathSegment(pathname, "/invoices") &&
			!matchesPathSegment(pathname, "/invoices/products"),
		label: "Invoices",
		description: "Standard and pro-forma documents",
	},
];

const navItems = [
	{
		to: "/pipeline",
		icon: Target,
		match: (pathname: string) => matchesPathSegment(pathname, "/pipeline"),
		label: "Pipeline",
		description: "Track deals from first contact to a quote",
	},
	{
		to: "/clients",
		icon: Users,
		match: (pathname: string) => matchesPathSegment(pathname, "/clients"),
		label: "Clients",
		description: "Manage contacts and billing terms",
	},
	{
		to: "/reports",
		icon: ChartNoAxesCombined,
		match: (pathname: string) => matchesPathSegment(pathname, "/reports"),
		label: "Reports",
		description: "Revenue and cash-flow clarity",
	},
	{
		to: "/expenses",
		icon: ReceiptText,
		match: (pathname: string) => matchesPathSegment(pathname, "/expenses"),
		label: "Expenses",
		description: "Log and categorise spend",
	},
	{
		to: "/invoices/products",
		icon: FileText,
		match: (pathname: string) =>
			matchesPathSegment(pathname, "/invoices/products"),
		label: "Products",
		description: "Review invoice line-item totals",
	},
];

const settingsItems = [
	{
		to: "/settings/compliance",
		icon: Scale,
		match: (pathname: string) =>
			matchesPathSegment(pathname, "/settings/compliance"),
		label: "Compliance",
		description: "Business identity, tax rules, and exports",
	},
	{
		to: "/settings/collections",
		icon: BellRing,
		match: (pathname: string) =>
			matchesPathSegment(pathname, "/settings/collections"),
		label: "Payment reminders",
		description: "Customer reminder emails and manual review",
	},
	{
		to: "/settings/recurring",
		icon: Repeat2,
		match: (pathname: string) =>
			matchesPathSegment(pathname, "/settings/recurring"),
		label: "Recurring billing",
		description: "Scheduled invoice generation",
	},
	{
		to: "/settings",
		icon: Settings,
		match: (pathname: string) => pathname === "/settings",
		label: "General",
		description: "Business profile and account plan",
	},
	{
		to: "/settings/security",
		icon: ShieldCheck,
		match: (pathname: string) =>
			matchesPathSegment(pathname, "/settings/security"),
		label: "Security",
		description: "Sessions, password, and linked sign-in providers",
	},
	{
		to: "/settings/integrations",
		icon: Blocks,
		match: (pathname: string) =>
			matchesPathSegment(pathname, "/settings/integrations"),
		label: "Integrations",
		description: "Planned connections to payment and accounting tools",
	},
] as const;

function CountBadge({ count }: { count: number | undefined }) {
	if (count === undefined) return null;
	return (
		<span className="ml-auto shrink-0 font-num text-[11px] tabular-nums text-ink-3">
			{count}
		</span>
	);
}

function ReminderBadge({ count }: { count: number | undefined }) {
	if (count === undefined) return null;
	if (count === 0) {
		return (
			<span className="ml-auto shrink-0 font-num text-[11px] tabular-nums text-ink-3">
				0
			</span>
		);
	}
	return (
		<span className="ml-auto shrink-0 rounded-full bg-warn-soft px-2 py-0.5 font-num text-[11px] tabular-nums text-warn">
			{count}
		</span>
	);
}

/**
 * A shell link whose `aria-current` follows the layout's own `match`
 * predicate, not TanStack Router's prefix rule.
 *
 * `<Link>` writes `aria-current="page"` from its default prefix matching and
 * spreads it last, so a passed attribute cannot override it: on a nested route
 * it marks both the parent and the child current (e.g. `/invoices` *and*
 * `/invoices/products`), which breaks the WAI-ARIA rule that exactly one item
 * is current. `useLinkProps` gives the same `href`, preloading and navigation
 * handlers without that attribute, so the attribute is set here from `active`.
 */
function SidebarNavLink({
	to,
	active,
	className,
	title,
	onNavigate,
	children,
}: {
	to: string;
	active: boolean;
	className?: string;
	title?: string;
	onNavigate: () => void;
	children: ReactNode;
}) {
	const linkProps = useLinkProps({ to, onClick: onNavigate });
	// Drop the router's own `aria-current` (spread last by `<Link>`, so a prop
	// cannot override it) and set it from `active` instead. Any `data-status`
	// the router also emits is harmless and left in place.
	const { "aria-current": _routerAriaCurrent, ...anchorProps } = linkProps;

	return (
		<a
			{...anchorProps}
			title={title}
			className={className}
			aria-current={active ? "page" : undefined}
		>
			{children}
		</a>
	);
}

export function DashboardLayout() {
	const location = useLocation();
	const navigate = useNavigate();
	const mainRef = useRef<HTMLElement | null>(null);
	const contentRef = useRef<HTMLDivElement | null>(null);
	const workspaceEnsureAttemptedRef = useRef(false);
	const shouldReduceMotion = useReducedMotion();
	const [ensuringWorkspace, setEnsuringWorkspace] = useState(false);
	const [navOpen, setNavOpen] = useState(false);
	const [paletteOpen, setPaletteOpen] = useState(false);
	// H-4: below `lg` the sidebar is an off-canvas drawer; when closed it only
	// slides off-screen (translate-x) and stays in the tab order, so keyboard
	// focus could land on hidden links. Track the desktop breakpoint (Tailwind's
	// `lg`) so only the collapsed mobile drawer is made `inert`; on desktop the
	// static column stays interactive with `navOpen` false.
	const isDesktopNav = useMinWidth(1024);
	const [resendingVerification, setResendingVerification] = useState(false);
	const [verificationMessage, setVerificationMessage] = useState<string | null>(
		null,
	);

	// Use unified auth hook
	const {
		data: session,
		isPending,
		isConvexAuthenticated,
		workspaces,
		workspaceContext,
		workspaceQueriesPending,
		canUseSupabase,
	} = useDashboardAuth();

	const sessionUserId = session?.user?.id;
	const { client: supabaseClient } = useSupabaseSession(sessionUserId);
	const canCount = Boolean(supabaseClient && sessionUserId);

	const { data: invoiceCount } = useQuery({
		queryKey: [
			"supabase-invoices",
			"summary",
			sessionUserId,
			defaultInvoiceArgs,
		],
		queryFn: () => {
			if (!supabaseClient || !sessionUserId)
				throw new Error("Supabase session unavailable.");
			return listInvoiceSummary(
				supabaseClient,
				sessionUserId,
				defaultInvoiceArgs,
			);
		},
		// Same cache entry the invoices page reads; derive the count so the
		// stored shape never changes.
		select: (summary) =>
			summary.currencySummaries.reduce(
				(total, item) => total + item.totalCount,
				0,
			),
		enabled: canCount,
		staleTime: 60_000,
	});

	const { data: clientCount } = useQuery({
		queryKey: ["supabase-clients", sessionUserId ?? "none", ""],
		queryFn: () => {
			if (!supabaseClient || !sessionUserId)
				throw new Error("Supabase session unavailable.");
			return listClients(supabaseClient, sessionUserId, {
				q: "",
				status: "all",
			});
		},
		select: (rows) => rows.length,
		enabled: canCount,
		staleTime: 60_000,
	});

	const { data: productCount } = useQuery({
		queryKey: ["products", sessionUserId, "", "all", "all"],
		queryFn: () => {
			if (!supabaseClient || !sessionUserId)
				throw new Error("Supabase session unavailable.");
			return listProducts(supabaseClient, sessionUserId, {
				q: "",
				type: "all",
				status: "all",
			});
		},
		select: (rows) => rows.length,
		enabled: canCount,
		staleTime: 60_000,
	});

	const { data: reminderCount } = useQuery({
		queryKey: ["supabase-collection-overview", sessionUserId ?? "none", 3],
		queryFn: () => {
			if (!supabaseClient || !sessionUserId)
				throw new Error("Supabase session unavailable.");
			return getCollectionOverview(supabaseClient, sessionUserId, {
				daysBeforeDue: 3,
			});
		},
		select: (overview) => overview.stats.actionableCount,
		enabled: canCount,
		staleTime: 60_000,
	});

	const counts = useMemo(
		() => ({
			"/invoices": invoiceCount,
			"/clients": clientCount,
			"/invoices/products": productCount,
			"/settings/collections": reminderCount,
		}),
		[clientCount, invoiceCount, productCount, reminderCount],
	);

	const hasSession = Boolean(session?.user);
	const { setActive: setActiveWorkspace, ensure: ensureWorkspaceContext } =
		useWorkspaceActions();

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
				event.preventDefault();
				setPaletteOpen(true);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	useEffect(() => {
		if (
			isPending ||
			!isConvexAuthenticated ||
			!hasSession ||
			workspaceQueriesPending ||
			workspaceContext !== null ||
			workspaceEnsureAttemptedRef.current
		) {
			return;
		}

		workspaceEnsureAttemptedRef.current = true;
		setEnsuringWorkspace(true);
		const pendingBusinessName =
			typeof window !== "undefined"
				? window.sessionStorage.getItem(pendingBusinessNameKey)?.trim()
				: undefined;
		ensureWorkspaceContext({
			businessName: pendingBusinessName || undefined,
		})
			.then(() => {
				if (typeof window !== "undefined") {
					window.sessionStorage.removeItem(pendingBusinessNameKey);
				}
			})
			.catch((error) => {
				toast({
					title: "Could not prepare workspace",
					description: error instanceof Error ? error.message : "Unknown error",
					variant: "error",
				});
			})
			.finally(() => setEnsuringWorkspace(false));
	}, [
		hasSession,
		ensureWorkspaceContext,
		isConvexAuthenticated,
		isPending,
		workspaceContext,
		workspaceQueriesPending,
	]);

	const waitingForInitialSession = isPending && !hasSession;
	// Genuine first-time bootstrap only: reads settled through a live bridge
	// and there is no workspace at all. A null context on its own also covers
	// transient/refetch states for returning users, which must never wear the
	// provisioning label.
	const needsWorkspaceBootstrap =
		!waitingForInitialSession &&
		isConvexAuthenticated &&
		hasSession &&
		canUseSupabase &&
		!workspaceQueriesPending &&
		workspaceContext === null &&
		workspaces.length === 0 &&
		!workspaceEnsureAttemptedRef.current;
	const waitingForSupabaseSession =
		!waitingForInitialSession && hasSession && !isConvexAuthenticated;

	// The shell (and its main/content scroll nodes) only mounts below, so
	// Lenis waits for this exact negation of the loader gate.
	const shellReady =
		!waitingForInitialSession &&
		!isPending &&
		!waitingForSupabaseSession &&
		!workspaceQueriesPending &&
		!ensuringWorkspace &&
		!needsWorkspaceBootstrap;
	const lenisRef = useLenis({
		wrapperRef: mainRef,
		contentRef,
		ready: shellReady,
		disabled: shouldReduceMotion ?? false,
	});

	useEffect(() => {
		if (location.hash) return;

		const lenis = lenisRef.current;
		if (lenis) {
			lenis.scrollTo(0, { immediate: true });
			return;
		}

		mainRef.current?.scrollTo({
			top: 0,
			behavior: shouldReduceMotion ? "auto" : "smooth",
		});
	}, [location.pathname, location.search, location.hash, shouldReduceMotion]);

	// Settled absence of session: every pending gate below has resolved and
	// there is no signed-in user, so this protected route is a dead end. Send
	// the user to /auth carrying the return path instead of rendering nothing
	// (the previous `return null` drew an empty dark screen).
	//
	// The return path is captured from `window.location` — not the router's
	// `location` — because a router transition to /auth can begin before this
	// effect runs; reading `location.pathname` at that point yields /auth and
	// clobbers the value, which the auth page then rejects (it refuses /auth
	// targets) and silently drops back to /invoices. `window.location` is
	// atomic and still holds the protected path at this settled commit.
	const authReturnPath =
		!isPending && !session?.user && typeof window !== "undefined"
			? window.location.pathname + window.location.search
			: null;
	useEffect(() => {
		if (authReturnPath === null) return;
		void navigate({
			to: "/auth",
			search: { redirect: authReturnPath },
			replace: true,
		});
	}, [authReturnPath, navigate]);

	// Verification is checked before any of the provisioning gates: an
	// unverified session cannot mint the Supabase bridge token, so every later
	// gate would wait forever on a bridge that will never succeed.
	const sessionNeedsVerification = session?.user?.emailVerified === false;

	const onResendVerification = async () => {
		const address = session?.user?.email;
		if (!address || resendingVerification) return;

		setResendingVerification(true);
		setVerificationMessage(null);
		try {
			const result = await authClient.sendVerificationEmail({
				email: address,
				callbackURL: verificationCallbackURL(
					window.location.pathname + window.location.search,
				),
			});
			setVerificationMessage(
				result.error
					? (result.error.message ??
							"Could not send the verification email. Try again in a moment.")
					: "Verification email sent. Check your inbox.",
			);
		} catch {
			setVerificationMessage(
				"Could not send the verification email. Try again in a moment.",
			);
		} finally {
			setResendingVerification(false);
		}
	};

	if (sessionNeedsVerification) {
		return (
			<div className="hm-app flex min-h-dvh items-center justify-center bg-paper p-6 text-ink">
				<div className="ui-panel w-full max-w-md rounded-[var(--hm-r-card)] border border-rule bg-paper p-6 sm:p-8">
					<h1
						className="text-[30px] font-extrabold tracking-[-0.028em] text-ink"
						style={{ fontFamily: "var(--hm-font-display)", lineHeight: 1.06 }}
					>
						Verify your email
					</h1>
					<p className="mt-2 text-sm leading-6 text-ink-3">
						Confirm{" "}
						<span className="font-medium text-ink">
							{session?.user?.email ?? "your email address"}
						</span>{" "}
						to open your workspace. The verification link expires after one
						hour.
					</p>

					{verificationMessage ? (
						<p
							role="status"
							className="mt-4 rounded-[var(--hm-r-input)] border border-warn-line bg-warn-soft px-3 py-2 text-sm text-warn"
						>
							{verificationMessage}
						</p>
					) : null}

					<Button
						type="button"
						onClick={() => {
							void onResendVerification();
						}}
						disabled={resendingVerification}
						className="hm-btn hm-btn--primary mt-4 h-11 w-full"
					>
						{resendingVerification ? (
							<>
								<Spinner size={16} className="mr-2" />
								Sending
							</>
						) : (
							"Resend verification email"
						)}
					</Button>

					<button
						type="button"
						onClick={async () => {
							await authClient.signOut();
							await navigate({ to: "/auth" });
						}}
						className="mt-3 block w-full text-center text-sm text-ink-3 transition-colors duration-150 hover:text-brand"
					>
						Sign out
					</button>
				</div>
			</div>
		);
	}

	if (
		waitingForInitialSession ||
		isPending ||
		waitingForSupabaseSession ||
		workspaceQueriesPending ||
		ensuringWorkspace ||
		needsWorkspaceBootstrap
	) {
		// The provisioning claim is reserved for actual first-time workspace
		// creation; every other wait is a bare spinner.
		const isProvisioning = ensuringWorkspace || needsWorkspaceBootstrap;
		return (
			<div className="hm-app flex h-dvh w-full items-center justify-center bg-paper">
				<AppLoader
					label={isProvisioning ? "Setting up your workspace" : null}
				/>
			</div>
		);
	}

	// Transient frame while the redirect effect above fires; never a resting
	// state. A signed-in user never reaches this line.
	if (!session?.user) {
		return null;
	}

	const activeWorkspace = workspaces.find((workspace) => workspace.isActive);
	const workspaceLabel =
		workspaceContext?.name ?? activeWorkspace?.name ?? "Select workspace";
	const canSwitchWorkspace = workspaces.length > 1;
	const invoicesActive = invoiceTypeItems.some((item) =>
		item.match(location.pathname),
	);
	const activePageLabel =
		invoiceTypeItems.find((item) => item.match(location.pathname))?.label ??
		[...navItems, ...settingsItems].find((item) =>
			item.match(location.pathname),
		)?.label ??
		"Workspace";
	const ownerInitial = (session.user.name ?? session.user.email ?? "?")
		.slice(0, 1)
		.toUpperCase();
	const switchWorkspace = async (workspaceId: string) => {
		if (activeWorkspace?.id === workspaceId) return;

		try {
			await setActiveWorkspace({ workspaceId });
			toast({ title: "Workspace switched", variant: "success" });
		} catch (error) {
			toast({
				title: "Could not switch workspace",
				description: error instanceof Error ? error.message : "Unknown error",
				variant: "error",
			});
		}
	};

	const navLinkClass = (active: boolean) =>
		`relative flex w-full items-center gap-3 rounded-[var(--hm-r-input)] px-3 py-2 text-left transition-[background-color,color] duration-200 ${
			active
				? "bg-[linear-gradient(90deg,var(--hm-accent-soft),transparent_95%)] before:absolute before:bottom-2 before:left-0 before:top-2 before:w-0.5 before:rounded-full before:bg-brand"
				: "border border-transparent text-ink-3 hover:border-rule hover:bg-paper-3"
		}`;

	return (
		<div className="hm-app flex h-dvh min-h-0 overflow-hidden text-ink">
			{navOpen ? (
				<button
					type="button"
					aria-label="Close navigation"
					onClick={() => setNavOpen(false)}
					className="fixed inset-0 z-30 bg-[var(--hm-scrim)] lg:hidden"
				/>
			) : null}
			<aside
				inert={!navOpen && !isDesktopNav}
				className={`fixed inset-y-0 left-0 z-40 flex h-full min-h-0 w-[240px] shrink-0 flex-col border-r border-rule bg-paper transition-transform duration-200 lg:static lg:z-auto lg:translate-x-0 ${
					navOpen ? "translate-x-0" : "-translate-x-full"
				}`}
			>
				<div className="border-b border-rule px-5 py-5">
					<SidebarNavLink
						to="/invoices"
						active={false}
						onNavigate={() => setNavOpen(false)}
						className="flex items-center gap-3"
					>
						<InvoiclySymbol className="h-7 w-auto" />
						<div>
							<p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.24em] text-ink">
								Invoicly
								<PlanBadge />
							</p>
							<p className="text-xs text-ink-3">Operations workspace</p>
						</div>
					</SidebarNavLink>
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<button
								type="button"
								data-tour="workspace-switcher"
								className="mt-4 flex h-10 w-full items-center justify-between gap-2 rounded-[var(--hm-r-btn)] border border-rule bg-paper px-3 text-left text-sm text-ink transition-colors hover:border-brand-line hover:bg-brand-soft"
							>
								<span className="flex min-w-0 items-center gap-2">
									<Building2 className="h-4 w-4 shrink-0 text-brand" />
									<span className="truncate">{workspaceLabel}</span>
								</span>
								<ChevronsUpDown className="h-4 w-4 shrink-0 text-ink-3" />
							</button>
						</DropdownMenuTrigger>
						<DropdownMenuContent
							align="start"
							className="min-w-[240px] border-rule bg-paper-2 p-1 text-ink"
						>
							<div className="px-2 py-2 text-xs font-medium uppercase tracking-[0.08em] text-ink-3">
								Workspace
							</div>
							{workspaces.length === 0 ? (
								<DropdownMenuItem disabled className="text-ink-3">
									No workspace available
								</DropdownMenuItem>
							) : (
								workspaces.map((workspace) => (
									<DropdownMenuItem
										key={workspace.id}
										disabled={!canSwitchWorkspace && workspace.isActive}
										className="gap-2 focus:bg-brand-soft"
										onClick={() => {
											void switchWorkspace(workspace.id);
										}}
									>
										<Check
											className={`h-4 w-4 ${
												workspace.isActive ? "opacity-100" : "opacity-0"
											}`}
										/>
										<span className="min-w-0 flex-1 truncate">
											{workspace.name}
										</span>
										<span className="text-xs text-ink-3">{workspace.role}</span>
									</DropdownMenuItem>
								))
							)}
						</DropdownMenuContent>
					</DropdownMenu>
				</div>

				<div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
					<nav className="space-y-4" aria-label="Primary" data-tour="nav">
						<div>
							<p className="px-3 pb-1 text-[11px] font-medium uppercase tracking-[0.08em] text-ink-3">
								Workspace
							</p>
							<div className="space-y-0.5">
								<SidebarNavLink
									to="/invoices"
									active={invoicesActive}
									onNavigate={() => setNavOpen(false)}
									className={navLinkClass(invoicesActive)}
								>
									<LayoutGrid
										className={`h-4 w-4 shrink-0 ${
											invoicesActive ? "text-brand" : "text-ink-3"
										}`}
									/>
									<span
										className={`min-w-0 flex-1 truncate text-sm font-medium ${
											invoicesActive ? "text-ink" : "text-ink-2"
										}`}
									>
										Invoices
									</span>
									<CountBadge count={counts["/invoices"]} />
								</SidebarNavLink>

								{navItems.map((item) => {
									const Icon = item.icon;
									const active = item.match(location.pathname);

									return (
										<SidebarNavLink
											key={item.to}
											to={item.to}
											active={active}
											onNavigate={() => setNavOpen(false)}
											className={navLinkClass(active)}
										>
											<Icon
												className={`h-4 w-4 shrink-0 ${
													active ? "text-brand" : "text-ink-3"
												}`}
											/>
											<span
												className={`min-w-0 flex-1 truncate text-sm font-medium ${
													active ? "text-ink" : "text-ink-2"
												}`}
											>
												{item.label}
											</span>
											{item.to === "/clients" ? (
												<CountBadge count={counts["/clients"]} />
											) : item.to === "/invoices/products" ? (
												<CountBadge count={counts["/invoices/products"]} />
											) : null}
										</SidebarNavLink>
									);
								})}
							</div>
						</div>

						<div className="border-t border-rule pt-3">
							<p className="px-3 text-[11px] font-medium uppercase tracking-[0.08em] text-ink-3">
								Settings
							</p>
							<div className="mt-1 space-y-0.5">
								{settingsItems.map((item) => {
									const Icon = item.icon;
									const active = item.match(location.pathname);
									const disabled = "disabled" in item && item.disabled;

									if (disabled) {
										return (
											<div
												key={item.to}
												aria-disabled="true"
												className="flex cursor-not-allowed items-center gap-3 rounded-[var(--hm-r-btn)] border border-transparent px-3 py-2 text-ink-3 opacity-70"
												title="Coming soon"
											>
												<Icon className="h-4 w-4 shrink-0 text-ink-3" />
												<div className="min-w-0 flex-1">
													<div className="flex items-center gap-2">
														<p className="text-sm font-medium text-ink-3">
															{item.label}
														</p>
														<span className="rounded-sm border border-brand-line bg-brand-soft px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-[0.06em] text-brand-on-soft">
															Soon
														</span>
													</div>
												</div>
											</div>
										);
									}

									return (
										<SidebarNavLink
											key={item.to}
											to={item.to}
											active={active}
											title={item.description}
											onNavigate={() => setNavOpen(false)}
											className={navLinkClass(active)}
										>
											<Icon
												className={`h-4 w-4 shrink-0 ${
													active ? "text-brand" : "text-ink-3"
												}`}
											/>
											<span
												className={`min-w-0 flex-1 truncate text-sm font-medium ${
													active ? "text-ink" : "text-ink-2"
												}`}
											>
												{item.label}
											</span>
											{item.to === "/settings/collections" ? (
												<ReminderBadge
													count={counts["/settings/collections"]}
												/>
											) : null}
										</SidebarNavLink>
									);
								})}
							</div>
						</div>
					</nav>
				</div>

				<div className="flex items-center gap-3 border-t border-rule px-5 py-3">
					<span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-brand-line bg-brand-soft text-[11px] font-semibold text-brand-on-soft">
						{ownerInitial}
					</span>
					<div className="min-w-0">
						<p className="truncate text-[13px] font-medium text-ink">
							{session.user.name ?? "Owner"}
						</p>
						<p className="truncate text-xs text-ink-3">{workspaceLabel}</p>
					</div>
				</div>
			</aside>

			<div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
				<header className="shrink-0 border-b border-rule bg-paper/92 backdrop-blur-md">
					<div className="flex h-14 items-center justify-between gap-4 px-4 lg:px-7">
						<div className="flex min-w-0 items-center gap-3">
							<button
								type="button"
								data-tour="nav-toggle"
								aria-label="Open navigation"
								onClick={() => setNavOpen(true)}
								className="grid h-9 w-9 shrink-0 place-items-center rounded-[var(--hm-r-btn)] border border-rule bg-paper-2 text-ink-3 transition-colors hover:border-brand-line hover:bg-brand-soft hover:text-ink lg:hidden"
							>
								<Menu className="h-4 w-4" />
							</button>
							<p className="flex min-w-0 items-center gap-2 text-[13px] text-ink-3">
								<InvoiclySymbol className="h-5 w-auto" />
								<span className="hidden min-w-0 truncate sm:inline">
									{workspaceLabel}
								</span>
								<span className="mx-2 hidden sm:inline">/</span>
								{/* Below 360 px the header controls leave no room for the page
								    title, and a truncated "Inv…" reads as a fault. The page
								    heading below still names the screen. */}
								<span className="hidden min-w-0 truncate font-medium text-ink min-[360px]:inline">
									{activePageLabel}
								</span>
							</p>
						</div>

						<div className="flex items-center gap-2" data-tour="account">
							{/* Below md the search field is hidden, and a phone has no ⌘K.
							    Without this the palette was unreachable on every phone. */}
							<button
								type="button"
								data-tour="search"
								onClick={() => setPaletteOpen(true)}
								aria-label="Search or jump to"
								title="Search or jump to"
								className="grid h-9 w-9 place-items-center rounded-[var(--hm-r-btn)] border border-rule bg-paper-2 text-ink-3 transition-colors hover:border-brand-line hover:bg-brand-soft hover:text-ink md:hidden"
							>
								<Search className="h-4 w-4" />
							</button>
							<button
								type="button"
								data-tour="search"
								onClick={() => setPaletteOpen(true)}
								className="hidden h-[34px] w-[260px] items-center gap-2.5 rounded-[var(--hm-r-input)] border border-rule bg-paper px-3 pl-3 text-left text-[13px] text-ink-3 transition-colors hover:border-brand-line hover:text-ink-2 md:flex"
							>
								<Search className="h-4 w-4 shrink-0" />
								<span className="flex-1 truncate">Search or jump to…</span>
								<kbd className="rounded-md border border-rule bg-paper-2 px-1.5 py-0.5 font-num text-[11px]">
									⌘K
								</kbd>
							</button>
							<TextSizeToggle className="h-9 w-9 rounded-[var(--hm-r-btn)] border border-rule bg-paper-2 text-ink-3 hover:border-brand-line hover:bg-brand-soft hover:text-ink" />
							<ThemeToggle className="h-9 w-9 rounded-[var(--hm-r-btn)] border border-rule bg-paper-2 text-ink-3 hover:border-brand-line hover:bg-brand-soft hover:text-ink" />
							<ProfileDropdown
								name={session.user.name}
								email={session.user.email}
								image={session.user.image}
								onSignOut={async () => {
									await authClient.signOut();
									await navigate({ to: "/auth" });
								}}
							/>
						</div>
					</div>
				</header>

				<main
					ref={mainRef}
					className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 pb-10 lg:px-7 lg:py-7 lg:pb-12"
				>
					<div ref={contentRef} className="mx-auto w-full max-w-[1180px]">
						<AccountTrialBanner />
						<RouteTransition routeKey={location.pathname}>
							<Outlet />
						</RouteTransition>
					</div>
				</main>
			</div>
			<CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
			<OnboardingTour userId={session.user.id} />
			<GuidedFlows />
		</div>
	);
}
