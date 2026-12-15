import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
	ArrowRight,
	CheckCircle2,
	Download,
	Landmark,
	Trash2,
	Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { FormField } from "#/components/redesign/form-field";
import { Panel } from "#/components/redesign/panel";
import { SettingsSection } from "#/components/redesign/settings-section";
import { StatusPill } from "#/components/redesign/status-pill";
import { Tabs } from "#/components/redesign/tabs";
import { MembersPanel } from "#/components/settings/members-panel";
import { PlanPanel } from "#/components/settings/plan-panel";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "#/components/ui/alert-dialog";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { PanelLoader } from "#/components/ui/panel-loader";
import { Textarea } from "#/components/ui/textarea";
import { toast } from "#/components/ui/use-toast";
import { canConfirmAccountDeletion } from "#/features/account/deletion-confirmation";
import { AiDraftingSettingsPanel } from "#/features/ai/ai-drafting-settings";
import { NIGERIA_TAX_RULE_SET_VERSION } from "#/features/compliance/nigeria";
import {
	composeSupplierAddress,
	NIGERIA_TIN_MAX_DIGITS,
	NIGERIA_TIN_MIN_DIGITS,
	SUPPLIER_ADDRESS_MAX_LENGTHS,
	type SupplierProfileIssueCode,
	type SupplierProfileValidation,
	supplierProfileBanner,
	supplierProfileIssueMessage,
	validateSupplierProfile,
} from "#/features/compliance/supplier-profile";
import { authClient } from "#/lib/auth-client";
import { TRIAL_INVOICE_CAP } from "#/lib/entitlement";
import {
	LOGO_ACCEPT_ATTRIBUTE,
	logoUploadErrorMessage,
	normalizeLogoFile,
} from "#/lib/logo-upload";
import { useSupabaseSession } from "#/lib/supabase-session";
import { useEntitlement } from "#/lib/use-entitlement";
import { isWorkspaceViewer } from "#/lib/workspace-role";
import {
	getWorkspaceSettings,
	SUPPLIER_PROFILE_REJECTION_PREFIX,
	upsertWorkspaceSettings,
} from "#/server/data/compliance";

export const Route = createFileRoute("/settings/")({
	component: SettingsPage,
});

type BusinessForm = {
	name: string;
	legalName: string;
	email: string;
	phone: string;
	addressStreet: string;
	addressLga: string;
	addressState: string;
	country: string;
	logoUrl: string;
	taxId: string;
	rcNumber: string;
	paymentDetails: string;
	defaultCurrency: string;
	defaultPaymentTermsDays: string;
	invoiceNumberMode: "prefix" | "business_name";
	invoiceNumberPrefix: string;
	nextInvoiceSequence: string;
};

type FormErrors = Partial<Record<keyof BusinessForm | "logo", string>>;

/** The four views of the General surface (reference: Business / Invoicing /
 * Plan & team / Advanced). Client state — the surface stays on `/settings`. */
type GeneralTab = "business" | "invoicing" | "plan" | "advanced";

const initialForm: BusinessForm = {
	name: "",
	legalName: "",
	email: "",
	phone: "",
	addressStreet: "",
	addressLga: "",
	addressState: "",
	country: "NG",
	logoUrl: "",
	taxId: "",
	rcNumber: "",
	paymentDetails: "",
	defaultCurrency: "NGN",
	defaultPaymentTermsDays: "14",
	invoiceNumberMode: "prefix",
	invoiceNumberPrefix: "INV",
	nextInvoiceSequence: "1",
};

/** The seven identity fields whose completion the Business tab meters. */
const REQUIRED_FIELD_COUNT = 7;

const CURRENCY_SYMBOLS: Record<string, string> = {
	NGN: "₦",
	USD: "$",
	GBP: "£",
	EUR: "€",
};

function formatDate(value: unknown) {
	if (!value) return "Not available";

	const date =
		value instanceof Date ||
		typeof value === "string" ||
		typeof value === "number"
			? new Date(value)
			: null;
	if (!date) return "Not available";
	if (Number.isNaN(date.getTime())) return "Not available";

	return new Intl.DateTimeFormat(undefined, {
		month: "short",
		day: "numeric",
		year: "numeric",
	}).format(date);
}

function formatPhone(value: string) {
	const allowed = value.replace(/[^\d+()\-\s]/g, "");
	return allowed.replace(/\s{2,}/g, " ").trimStart();
}

function currencySymbol(code: string) {
	return CURRENCY_SYMBOLS[code.trim().toUpperCase()] ?? "₦";
}

function invoicePreviewNumber(form: BusinessForm) {
	const n = String(Number.parseInt(form.nextInvoiceSequence, 10) || 1);
	if (form.invoiceNumberMode === "business_name") {
		const stripped =
			form.name
				.trim()
				.toUpperCase()
				.replace(/[^A-Z0-9]/g, "") || "INV";
		return `${stripped}-2026-${n.padStart(4, "0")}`;
	}
	const prefix = form.invoiceNumberPrefix.trim().toUpperCase() || "INV";
	return `${prefix}-2026-${n.padStart(6, "0")}`;
}

const PROFILE_ISSUE_FIELDS: Partial<
	Record<SupplierProfileIssueCode, keyof BusinessForm>
> = {
	tin_required: "taxId",
	tin_format: "taxId",
	tin_placeholder: "taxId",
	cac_rc_required: "rcNumber",
	cac_rc_format: "rcNumber",
	cac_rc_placeholder: "rcNumber",
	address_street_required: "addressStreet",
	address_street_too_long: "addressStreet",
	address_lga_too_long: "addressLga",
	address_state_required: "addressState",
	address_state_too_long: "addressState",
	address_country_required: "country",
};

function profileValidationFor(form: BusinessForm): SupplierProfileValidation {
	return validateSupplierProfile({
		tin: form.taxId,
		rcNumber: form.rcNumber,
		address: {
			street: form.addressStreet,
			lga: form.addressLga,
			state: form.addressState,
			countryCode: form.country,
		},
	});
}

function validate(form: BusinessForm): FormErrors {
	const errors: FormErrors = {};

	if (!form.name.trim()) errors.name = "Business name is required.";
	if (!form.email.trim()) {
		errors.email = "Business email is required.";
	} else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) {
		errors.email = "Enter a valid email address.";
	}

	// B1 supplier profile: validated TIN, required CAC RC, structured address.
	// Same rules the server enforces — the client check is UX, the server is
	// the boundary.
	// Only blocking profile issues become inline field errors. Warnings (e.g.
	// the unconfirmed TIN shape) must not look save-blocking; the "flagged for
	// review" banner surfaces them after a successful save.
	const profile = profileValidationFor(form);
	for (const issue of profile.issues) {
		if ((issue.severity ?? "blocking") !== "blocking") continue;
		const field = PROFILE_ISSUE_FIELDS[issue.code];
		if (field && !errors[field]) errors[field] = issue.message;
	}

	if (
		form.defaultCurrency.trim() &&
		!/^[A-Z]{3}$/.test(form.defaultCurrency.trim())
	) {
		errors.defaultCurrency = "Use a 3-letter currency code like NGN.";
	}
	if (
		form.invoiceNumberMode === "prefix" &&
		!/^[A-Z0-9]{2,12}$/.test(form.invoiceNumberPrefix.trim())
	) {
		errors.invoiceNumberPrefix =
			"Invoice prefix must be 2-12 letters or numbers.";
	}

	return errors;
}

/** The small accent "Required" marker used in field labels (reference `.req`). */
function RequiredMark() {
	return (
		<span className="ml-1.5 text-[11px] font-semibold text-brand-on-soft">
			Required
		</span>
	);
}

/** Live trial / lapsed-trial status for the page header. The Upgrade action
 * jumps to the Plan & team tab — the single buyer surface lives there. */
function TrialStatus({ onUpgrade }: { onUpgrade: () => void }) {
	const { status, trialDaysRemaining, entitlement } = useEntitlement();

	if (status === "trial") {
		const used =
			typeof entitlement?.issuedInvoiceCount === "number"
				? entitlement.issuedInvoiceCount
				: null;
		return (
			<div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-full border border-info-line bg-info-soft py-1.5 pr-1.5 pl-4 text-[13px] text-info">
				<span className="font-semibold text-ink">Free trial</span>
				<span className="text-ink-2">
					{trialDaysRemaining === 1
						? "1 day left"
						: `${trialDaysRemaining} days left`}{" "}
					·{" "}
					{used === null
						? `up to ${TRIAL_INVOICE_CAP} invoices`
						: `${used} of ${TRIAL_INVOICE_CAP} invoices used`}
				</span>
				<button
					type="button"
					onClick={onUpgrade}
					className="inline-flex h-7 items-center rounded-full bg-info px-3 text-xs font-semibold text-brand-ink transition-opacity hover:opacity-90"
				>
					Upgrade
				</button>
			</div>
		);
	}

	if (status === "expired") {
		return (
			<div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-full border border-warn-line bg-warn-soft py-1.5 pr-1.5 pl-4 text-[13px] text-warn">
				<span className="font-semibold text-ink">Trial ended</span>
				<span className="text-ink-2">
					Editing is paused. Reading and exports still work.
				</span>
				<button
					type="button"
					onClick={onUpgrade}
					className="inline-flex h-7 items-center rounded-full bg-warn px-3 text-xs font-semibold text-brand-ink transition-opacity hover:opacity-90"
				>
					Upgrade
				</button>
			</div>
		);
	}

	return null;
}

/** Sticky save bar pinned to the bottom of the working column (reference
 * `.savebar`). Copy reflects the required-field meter, not just dirtiness. */
function SaveBar({
	dirty,
	saving,
	requiredInvalid,
	requiredMissing,
	onDiscard,
	onSave,
}: {
	dirty: boolean;
	saving: boolean;
	requiredInvalid: boolean;
	requiredMissing: number;
	onDiscard: () => void;
	onSave: () => void;
}) {
	const saved = !dirty && requiredMissing === 0;
	const message = saved
		? "All changes saved"
		: requiredMissing > 0
			? `${requiredMissing} required field${requiredMissing === 1 ? "" : "s"} still empty`
			: "Unsaved changes";
	return (
		<div className="sticky bottom-6 z-[5] flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rule bg-paper-3/95 py-2.5 pr-2.5 pl-5 shadow-lg backdrop-blur">
			<span className="inline-flex items-center gap-2.5 text-[13px] text-ink-2">
				{saved ? (
					<CheckCircle2
						className="size-4 flex-none text-ok"
						aria-hidden="true"
					/>
				) : (
					<span
						aria-hidden="true"
						className="size-2 flex-none rounded-full bg-warn"
					/>
				)}
				{message}
			</span>
			<div className="flex gap-2">
				<Button
					type="button"
					variant="outline"
					onClick={onDiscard}
					disabled={!dirty}
					className="h-9 rounded-md border-rule bg-transparent px-3 text-sm text-ink-2 hover:bg-paper-3"
				>
					Discard
				</Button>
				<Button
					type="button"
					disabled={saving || !dirty || requiredInvalid}
					onClick={onSave}
					className="h-9 rounded-md bg-brand-hi px-4 text-sm font-medium text-brand-ink hover:brightness-90 disabled:opacity-50"
				>
					{saving ? "Saving..." : "Save changes"}
				</Button>
			</div>
		</div>
	);
}

/** The sticky live invoice preview aside (reference `.prev` + `.paper`). */
function InvoicePreview({
	form,
	logoPreview,
	previewAddress,
	previewNumber,
	previewSymbol,
	previewTerms,
	previewInitial,
}: {
	form: BusinessForm;
	logoPreview: string | null;
	previewAddress: string;
	previewNumber: string;
	previewSymbol: string;
	previewTerms: string;
	previewInitial: string;
}) {
	return (
		<Panel
			title="Invoice preview"
			sub="Updates as you type"
			actions={<StatusPill tone="ok">Live</StatusPill>}
		>
			<div className="rounded-md border border-rule bg-paper-2 p-4">
				<div className="flex items-start justify-between gap-3">
					<div className="flex min-w-0 items-center gap-2.5">
						{logoPreview ? (
							<img
								src={logoPreview}
								alt=""
								aria-hidden="true"
								className="h-9 w-9 flex-none rounded-md object-cover"
							/>
						) : (
							<span
								aria-hidden="true"
								className="grid h-9 w-9 flex-none place-items-center rounded-md bg-brand-hi font-semibold text-brand-ink"
							>
								{previewInitial}
							</span>
						)}
						<div className="min-w-0">
							<p className="truncate text-[13px] font-semibold text-ink">
								{form.name.trim() || "Workspace name"}
							</p>
							<p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-ink-3">
								{previewAddress || "Business address"}
							</p>
						</div>
					</div>
					<div className="flex-none text-right">
						<p className="font-num text-[10px] font-semibold tracking-wide text-ink-3">
							INVOICE
						</p>
						<p className="mt-1 font-num text-xs font-medium tabular-nums text-ink">
							{previewNumber}
						</p>
					</div>
				</div>
				<div className="my-3.5 border-t border-rule" />
				<div className="flex items-center justify-between text-[11px] text-ink-3">
					<span>Bill to</span>
					<span>Due in {previewTerms} days</span>
				</div>
				<p className="mt-1 text-[11px] text-ink-2">Client name</p>
				<div className="my-3.5 border-t border-rule" />
				<div className="grid gap-1.5 text-[11px]">
					<div className="flex items-center justify-between gap-3">
						<span className="min-w-0 truncate text-ink-2">
							Solar panel 730W × 4
						</span>
						<span className="flex-none font-num tabular-nums text-ink">
							{previewSymbol}620,000
						</span>
					</div>
					<div className="flex items-center justify-between gap-3">
						<span className="min-w-0 truncate text-ink-2">
							Inverter 12KVA × 1
						</span>
						<span className="flex-none font-num tabular-nums text-ink">
							{previewSymbol}1,500,000
						</span>
					</div>
				</div>
				<div className="mt-2 flex items-center justify-between text-xs font-semibold">
					<span className="text-ink">Total</span>
					<span className="font-num tabular-nums text-ink">
						{previewSymbol}2,120,000
					</span>
				</div>
				<div className="mt-3.5 rounded-md bg-paper-3 p-2.5 text-[11px] leading-relaxed">
					<p className="font-semibold text-ink">Pay to</p>
					<p className="mt-0.5 whitespace-pre-line text-ink-2">
						{form.paymentDetails.trim() || "Bank name · Account number"}
					</p>
				</div>
			</div>
		</Panel>
	);
}

function SettingsPage() {
	const navigate = useNavigate();
	const { data: session } = authClient.useSession();
	const { client, invoiclyUserId } = useSupabaseSession(session?.user.id);
	const {
		data: workspace,
		isPending: settingsPending,
		isError: settingsError,
		refetch: refetchSettings,
	} = useQuery({
		queryKey: ["supabase-workspace-settings", invoiclyUserId],
		queryFn: () => getWorkspaceSettings(client!, invoiclyUserId!),
		enabled: Boolean(client && invoiclyUserId),
	});
	const fileInputRef = useRef<HTMLInputElement | null>(null);

	const [activeTab, setActiveTab] = useState<GeneralTab>("business");
	const [form, setForm] = useState<BusinessForm>(initialForm);
	const [savedForm, setSavedForm] = useState<BusinessForm>(initialForm);
	// Validation of the values from the last successful save; recomputes the
	// flagged-for-review banner immediately after saving instead of waiting
	// for the workspace refetch. Null until something is saved this session.
	const [savedProfile, setSavedProfile] =
		useState<SupplierProfileValidation | null>(null);
	const [errors, setErrors] = useState<FormErrors>({});
	const [logoPreview, setLogoPreview] = useState<string | null>(() => {
		if (typeof window === "undefined") return null;
		return window.localStorage.getItem("invoicly-business-logo");
	});
	const [savedLogo, setSavedLogo] = useState<string | null>(() => {
		if (typeof window === "undefined") return null;
		return window.localStorage.getItem("invoicly-business-logo");
	});
	const [saving, setSaving] = useState(false);
	const [deletingAccount, setDeletingAccount] = useState(false);
	const [deleteConfirm, setDeleteConfirm] = useState("");

	useEffect(() => {
		if (!workspace) return;

		const nextForm = {
			name: workspace.name ?? "",
			legalName: workspace.legalName ?? "",
			email: workspace.email || session?.user.email || "",
			phone: workspace.phone ?? "",
			addressStreet: workspace.addressStreet ?? workspace.address ?? "",
			addressLga: workspace.addressLga ?? "",
			addressState: workspace.addressState ?? "",
			country: workspace.countryCode ?? "NG",
			logoUrl: workspace.logoUrl ?? "",
			taxId: workspace.taxId ?? "",
			rcNumber: workspace.rcNumber ?? "",
			paymentDetails: workspace.paymentDetails ?? "",
			defaultCurrency: workspace.baseCurrency ?? "NGN",
			defaultPaymentTermsDays: String(workspace.defaultPaymentTermsDays ?? 14),
			invoiceNumberMode: workspace.invoiceNumberMode ?? "prefix",
			invoiceNumberPrefix: workspace.invoiceNumberPrefix ?? "INV",
			nextInvoiceSequence: String(workspace.nextInvoiceSequence ?? 1),
		};

		setForm(nextForm);
		setSavedForm(nextForm);
		// A fresh workspace read carries the authoritative flag columns, so it
		// supersedes any local post-save recomputation.
		setSavedProfile(null);
	}, [workspace, session?.user.email]);

	const updateField = (field: keyof BusinessForm, value: string) => {
		setForm((current) => ({ ...current, [field]: value }));
		setErrors((current) => ({ ...current, [field]: undefined }));
	};

	const onLogoChange = (file: File | undefined) => {
		setErrors((current) => ({ ...current, logo: undefined }));
		if (!file) return;

		void normalizeLogoFile(file)
			.then((result) => {
				setLogoPreview(result);
				if (typeof window !== "undefined") {
					window.localStorage.setItem("invoicly-business-logo", result);
				}
			})
			.catch((error: unknown) => {
				setErrors((current) => ({
					...current,
					logo: logoUploadErrorMessage(error),
				}));
			});
	};

	const resetForm = () => {
		setForm(savedForm);
		setLogoPreview(savedLogo);
		setErrors({});
	};

	const saveChanges = async () => {
		const nextErrors = validate(form);
		setErrors(nextErrors);

		if (Object.keys(nextErrors).length > 0 || !workspace) return;

		setSaving(true);
		try {
			if (!client || !invoiclyUserId)
				throw new Error("Supabase session unavailable.");
			await upsertWorkspaceSettings(client, invoiclyUserId, {
				name: form.name.trim(),
				legalName: form.legalName.trim() || form.name.trim(),
				email: form.email.trim(),
				phone: form.phone.trim() || undefined,
				website: workspace.website || undefined,
				taxId: form.taxId.trim(),
				rcNumber: form.rcNumber.trim(),
				addressStreet: form.addressStreet.trim(),
				// Empty string is an explicit clear; only `undefined` means "keep
				// the stored value" on the server, so never coerce a cleared LGA
				// back to undefined here.
				addressLga: form.addressLga.trim(),
				addressState: form.addressState.trim(),
				countryCode: form.country.trim().toUpperCase(),
				baseCurrency: form.defaultCurrency,
				sellerTaxStatus:
					(
						workspace as {
							sellerTaxStatus?:
								| "vat_registered"
								| "below_threshold_not_charging_vat"
								| "statutorily_exempt";
						}
					).sellerTaxStatus ?? "vat_registered",
				taxRuleSetVersion:
					(workspace as { taxRuleSetVersion?: string }).taxRuleSetVersion ??
					NIGERIA_TAX_RULE_SET_VERSION,
				atrs: (
					workspace as {
						atrs?: {
							environment?: "sandbox" | "production";
							credentialsConfigured: boolean;
						};
					}
				).atrs ?? {
					environment: "sandbox",
					credentialsConfigured: false,
				},
				reminderSignature: workspace.reminderSignature || undefined,
				remindersEnabled: workspace.remindersEnabled,
				logoUrl: logoPreview || form.logoUrl.trim() || undefined,
				paymentDetails: form.paymentDetails.trim() || undefined,
				defaultPaymentTermsDays: Number(form.defaultPaymentTermsDays) || 14,
				invoiceNumberMode: form.invoiceNumberMode,
				invoiceNumberPrefix:
					form.invoiceNumberPrefix.trim().toUpperCase() || "INV",
				nextInvoiceSequence: Number(form.nextInvoiceSequence) || 1,
			});
			setSavedForm(form);
			setSavedLogo(logoPreview);
			// Recompute the flagged-for-review banner from the values that were
			// just persisted (the server only accepts valid profiles), then
			// refresh the workspace so the stored flag columns catch up too.
			setSavedProfile(profileValidationFor(form));
			await refetchSettings();
			toast({ title: "Profile updated", variant: "success" });
		} catch (error) {
			const message = error instanceof Error ? error.message : "Unknown error";
			// A rejected registration profile names the failing fields and
			// limits (e.g. the 300/200/200 address caps); surface that text
			// directly instead of a generic save-failure message.
			const profileRejected = message.startsWith(
				SUPPLIER_PROFILE_REJECTION_PREFIX,
			);
			toast({
				title: profileRejected
					? "Check your registration details"
					: "Could not update profile",
				description: profileRejected
					? message.slice(SUPPLIER_PROFILE_REJECTION_PREFIX.length).trim()
					: message,
				variant: "error",
			});
		} finally {
			setSaving(false);
		}
	};

	const user = session?.user;
	const memberSince = formatDate(
		(user as { createdAt?: string | Date } | undefined)?.createdAt,
	);
	// GitHub-style confirmation: the typed keyword is the workspace's own
	// business name, not a fixed word such as "DELETE". It is empty until the
	// workspace loads, which keeps the action disabled.
	const deleteKeyword = (workspace?.name ?? "").trim();
	const canDeleteAccount =
		canConfirmAccountDeletion(deleteConfirm, deleteKeyword) && !deletingAccount;

	const handleDeleteAccount = async () => {
		if (!canDeleteAccount) return;

		setDeletingAccount(true);
		try {
			const response = await fetch("/api/auth/delete-user", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ callbackURL: "/" }),
			});
			if (!response.ok) {
				throw new Error("We couldn't delete your account. Please try again.");
			}
			if (typeof window !== "undefined") {
				window.localStorage.removeItem("invoicly-business-logo");
			}
			await authClient.signOut();
			toast({ title: "Account deleted", variant: "success" });
			await navigate({ to: "/", replace: true });
		} catch (error) {
			toast({
				title: "Could not delete account",
				description: error instanceof Error ? error.message : "Unknown error",
				variant: "error",
			});
			setDeletingAccount(false);
		}
	};

	const dirty =
		JSON.stringify(form) !== JSON.stringify(savedForm) ||
		logoPreview !== savedLogo;
	const requiredInvalid =
		!form.name.trim() ||
		!form.email.trim() ||
		!form.addressStreet.trim() ||
		!form.addressState.trim() ||
		!form.country.trim();
	const loaded = Boolean(workspace);
	const isViewer = isWorkspaceViewer(workspace?.role);
	const { isReadOnly } = useEntitlement();
	const nameError =
		errors.name ??
		(loaded && !form.name.trim() ? "Business name is required." : undefined);
	const emailError =
		errors.email ??
		(loaded && !form.email.trim() ? "Business email is required." : undefined);
	const profileBanner = supplierProfileBanner(
		{
			status: workspace?.supplierProfileStatus,
			issues: workspace?.supplierProfileIssues,
		},
		savedProfile,
	);
	const profileFlagged = profileBanner.flagged;
	const previewAddress = composeSupplierAddress({
		street: form.addressStreet,
		lga: form.addressLga,
		state: form.addressState,
	});

	const previewNumber = invoicePreviewNumber(form);
	const previewSymbol = currencySymbol(form.defaultCurrency);
	const previewInitial = (form.name.trim().charAt(0) || "?").toUpperCase();
	const previewTerms = form.defaultPaymentTermsDays.trim() || "14";
	const isPrefixMode = form.invoiceNumberMode === "prefix";

	// The Business tab meters completion across the seven required fields.
	const requiredFilled = [
		form.name,
		form.email,
		form.taxId,
		form.rcNumber,
		form.addressStreet,
		form.addressState,
		form.country,
	].filter((value) => value.trim().length > 0).length;
	const requiredMissing = REQUIRED_FIELD_COUNT - requiredFilled;
	const profileComplete = requiredMissing === 0;

	return (
		<div className="flex flex-col gap-8 pb-24">
			<header className="flex flex-wrap items-end justify-between gap-5">
				<div className="min-w-0">
					<h1 className="text-3xl font-semibold tracking-[-0.025em] text-ink">
						General
					</h1>
					<p className="mt-2 max-w-[560px] text-sm text-ink-3">
						Manage your business profile, invoice defaults and payment details.
					</p>
				</div>
				<TrialStatus onUpgrade={() => setActiveTab("plan")} />
			</header>

			<Tabs
				value={activeTab}
				onChange={(value) => setActiveTab(value as GeneralTab)}
				tabs={[
					{
						value: "business",
						label: (
							<span className="inline-flex items-center gap-2">
								Business
								{profileComplete ? null : (
									<span
										aria-hidden="true"
										className="size-1.5 rounded-full bg-brand"
									/>
								)}
							</span>
						),
					},
					{ value: "invoicing", label: "Invoicing" },
					{ value: "plan", label: "Plan & team" },
					{ value: "advanced", label: "Advanced" },
				]}
			/>

			{isViewer || isReadOnly ? (
				<div
					role="status"
					className="rounded-lg border border-rule bg-paper-2 px-4 py-3"
				>
					<p className="text-sm font-medium text-ink">Read-only access</p>
					<p className="mt-1 text-sm text-ink-3">
						{isReadOnly
							? "Your free trial ended or you have reached the 10-invoice trial limit. You can read everything and run exports; upgrade your plan to resume editing."
							: "You are a viewer in this workspace. You can read everything and run exports, but only the owner can change settings."}
					</p>
				</div>
			) : null}

			{settingsPending ? <PanelLoader label="Loading settings" /> : null}
			{!settingsPending && settingsError ? (
				<div className="rounded-lg border border-rule bg-paper p-6">
					<h2 className="text-[16px] font-semibold text-ink">
						Could not load settings
					</h2>
					<p className="mt-1 text-[13px] text-ink-3">
						Check your connection and try again.
					</p>
					<Button
						type="button"
						variant="outline"
						onClick={() => {
							void refetchSettings();
						}}
						className="mt-4 h-9 rounded-md border-rule bg-transparent px-3 text-sm text-ink-2 hover:bg-paper-3"
					>
						Retry
					</Button>
				</div>
			) : null}

			{!settingsPending && !settingsError && loaded ? (
				<>
					{activeTab === "business" ? (
						<div className="grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
							<div className="flex min-w-0 flex-col gap-8">
								{profileBanner.setupRequired ? (
									<div
										role="status"
										className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-brand-line bg-brand-soft px-5 py-4"
									>
										<div className="min-w-0">
											<p className="text-sm font-semibold text-ink">
												Complete your business profile
											</p>
											<p className="mt-1 text-[13px] text-ink-2">
												Add your TIN, CAC RC number and address. They print on
												every invoice you send.
											</p>
										</div>
										<div className="flex items-center gap-3 whitespace-nowrap text-[13px] text-ink-2">
											<div className="flex gap-1" aria-hidden="true">
												{Array.from({ length: REQUIRED_FIELD_COUNT }).map(
													(_, index) => (
														<span
															// biome-ignore lint/suspicious/noArrayIndexKey: fixed-length static meter
															key={index}
															className={`h-1.5 w-5 rounded-full ${
																index < requiredFilled ? "bg-brand" : "bg-rule"
															}`}
														/>
													),
												)}
											</div>
											<span>
												{requiredFilled} of {REQUIRED_FIELD_COUNT} required
												fields
											</span>
										</div>
									</div>
								) : null}
								{profileFlagged ? (
									<div
										role="status"
										className="rounded-lg border border-warn-line bg-warn-soft px-4 py-3"
									>
										<p className="text-sm font-medium text-warn">
											Supplier profile flagged for review
										</p>
										<p className="mt-1 text-sm text-ink-2">
											Saved registration details are incomplete or use a
											placeholder. Complete the TIN, CAC RC number and
											structured address below, then save. Nothing was deleted.
										</p>
										{profileBanner.codes.length ? (
											<ul className="mt-2 list-disc pl-5 text-xs text-ink-2">
												{profileBanner.codes.map((code) => (
													<li key={code}>
														{supplierProfileIssueMessage(
															code as SupplierProfileIssueCode,
														)}
													</li>
												))}
											</ul>
										) : null}
									</div>
								) : null}

								<SettingsSection
									title="Business profile"
									sub="Shown on every invoice you send."
								>
									<div className="flex flex-col gap-5">
										<div className="flex flex-wrap items-center gap-5">
											<button
												type="button"
												onClick={() => fileInputRef.current?.click()}
												aria-label="Upload business logo"
												className="flex h-[72px] w-[72px] flex-none items-center justify-center overflow-hidden rounded-lg border border-dashed border-brand-line bg-brand-soft text-2xl font-semibold text-brand-on-soft transition-[border-color,background-color] hover:border-brand focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_var(--color-focus)]"
											>
												{logoPreview ? (
													<img
														src={logoPreview}
														alt="Business logo"
														className="h-full w-full object-cover"
													/>
												) : (
													<span aria-hidden="true">{previewInitial}</span>
												)}
											</button>
											<div>
												<Button
													type="button"
													variant="outline"
													onClick={() => fileInputRef.current?.click()}
													className="h-10 rounded-md border-rule bg-transparent text-sm text-ink-2 hover:bg-paper-3"
												>
													<Upload className="mr-2 h-4 w-4" />
													Upload logo
												</Button>
												<p className="mt-2 text-xs text-ink-3">
													Max 2MB · square crop
												</p>
											</div>
											<input
												ref={fileInputRef}
												type="file"
												accept={LOGO_ACCEPT_ATTRIBUTE}
												className="hidden"
												aria-label="Business logo file"
												onChange={(event) =>
													onLogoChange(event.target.files?.[0])
												}
											/>
										</div>
										{errors.logo ? (
											<p role="alert" className="text-xs text-danger">
												{errors.logo}
											</p>
										) : null}
										<div className="grid gap-5 sm:grid-cols-2">
											<FormField
												label={
													<>
														Workspace name
														<RequiredMark />
													</>
												}
												error={nameError}
											>
												<Input
													data-tour="settings-business-name"
													value={form.name}
													onChange={(event) =>
														updateField("name", event.target.value)
													}
													className="rounded-md border-rule bg-paper text-ink focus-visible:border-brand"
												/>
											</FormField>
											<FormField label="Registered business name">
												<Input
													value={form.legalName}
													onChange={(event) =>
														updateField("legalName", event.target.value)
													}
													placeholder="Shown on invoices when different"
													className="rounded-md border-rule bg-paper text-ink focus-visible:border-brand"
												/>
											</FormField>
											<FormField
												label={
													<>
														Business email
														<RequiredMark />
													</>
												}
												error={emailError}
											>
												<Input
													type="email"
													value={form.email}
													onChange={(event) =>
														updateField("email", event.target.value)
													}
													className="rounded-md border-rule bg-paper text-ink focus-visible:border-brand"
												/>
											</FormField>
											<FormField label="Business phone" error={errors.phone}>
												<Input
													type="tel"
													value={form.phone}
													onChange={(event) =>
														updateField(
															"phone",
															formatPhone(event.target.value),
														)
													}
													className="rounded-md border-rule bg-paper text-ink focus-visible:border-brand"
												/>
											</FormField>
											<FormField
												label={
													<>
														TIN
														<RequiredMark />
													</>
												}
												error={errors.taxId}
												hint={`${NIGERIA_TIN_MIN_DIGITS}-${NIGERIA_TIN_MAX_DIGITS} digits from your tax record. Placeholder values are rejected.`}
											>
												<Input
													value={form.taxId}
													onChange={(event) =>
														updateField(
															"taxId",
															event.target.value
																.replace(/\D/g, "")
																.slice(0, NIGERIA_TIN_MAX_DIGITS),
														)
													}
													placeholder={`${NIGERIA_TIN_MIN_DIGITS}-${NIGERIA_TIN_MAX_DIGITS} digit TIN`}
													inputMode="numeric"
													aria-invalid={Boolean(errors.taxId)}
													className={`rounded-md bg-paper text-ink focus-visible:border-brand ${
														errors.taxId ? "border-danger" : "border-rule"
													}`}
												/>
											</FormField>
											<FormField
												label={
													<>
														CAC RC number
														<RequiredMark />
													</>
												}
												error={errors.rcNumber}
												hint="Company registration number, e.g. RC-1234567."
											>
												<Input
													value={form.rcNumber}
													onChange={(event) =>
														updateField(
															"rcNumber",
															event.target.value
																.toUpperCase()
																.replace(/\s+/g, "")
																.slice(0, 10),
														)
													}
													placeholder="RC-1234567"
													aria-invalid={Boolean(errors.rcNumber)}
													className={`rounded-md bg-paper text-ink focus-visible:border-brand ${
														errors.rcNumber ? "border-danger" : "border-rule"
													}`}
												/>
											</FormField>
										</div>
									</div>
								</SettingsSection>

								<SettingsSection
									title="Address"
									sub="Printed in the invoice header."
								>
									<div className="flex flex-col gap-5">
										<FormField
											label={
												<span className="flex items-center justify-between gap-3">
													<span>
														Street address
														<RequiredMark />
													</span>
													<span className="font-num text-[11px] font-normal text-ink-3 tabular-nums">
														{form.addressStreet.length} /{" "}
														{SUPPLIER_ADDRESS_MAX_LENGTHS.street}
													</span>
												</span>
											}
											error={errors.addressStreet}
											hint={`Up to ${SUPPLIER_ADDRESS_MAX_LENGTHS.street} characters.`}
										>
											<Textarea
												value={form.addressStreet}
												maxLength={SUPPLIER_ADDRESS_MAX_LENGTHS.street}
												onChange={(event) =>
													updateField("addressStreet", event.target.value)
												}
												placeholder="Street, building number, area"
												className="min-h-20 rounded-md border-rule bg-paper text-ink focus-visible:border-brand"
											/>
										</FormField>
										<div className="grid gap-5 sm:grid-cols-3">
											<FormField
												label="LGA"
												error={errors.addressLga}
												hint={`Up to ${SUPPLIER_ADDRESS_MAX_LENGTHS.lga} characters.`}
											>
												<Input
													value={form.addressLga}
													maxLength={SUPPLIER_ADDRESS_MAX_LENGTHS.lga}
													onChange={(event) =>
														updateField("addressLga", event.target.value)
													}
													placeholder="Local government area"
													className="rounded-md border-rule bg-paper text-ink focus-visible:border-brand"
												/>
											</FormField>
											<FormField
												label={
													<>
														State / region
														<RequiredMark />
													</>
												}
												error={errors.addressState}
												hint={`Up to ${SUPPLIER_ADDRESS_MAX_LENGTHS.state} characters.`}
											>
												<Input
													value={form.addressState}
													maxLength={SUPPLIER_ADDRESS_MAX_LENGTHS.state}
													onChange={(event) =>
														updateField("addressState", event.target.value)
													}
													placeholder="e.g. Lagos"
													className="rounded-md border-rule bg-paper text-ink focus-visible:border-brand"
												/>
											</FormField>
											<FormField
												label={
													<>
														Country
														<RequiredMark />
													</>
												}
												error={errors.country}
												hint="2-letter code."
											>
												<Input
													value={form.country}
													onChange={(event) =>
														updateField(
															"country",
															event.target.value
																.toUpperCase()
																.replace(/[^A-Z]/g, "")
																.slice(0, 2),
														)
													}
													placeholder="NG"
													aria-invalid={Boolean(errors.country)}
													className={`rounded-md bg-paper text-ink focus-visible:border-brand ${
														errors.country ? "border-danger" : "border-rule"
													}`}
												/>
											</FormField>
										</div>
									</div>
								</SettingsSection>

								{!isViewer && !isReadOnly ? (
									<SaveBar
										dirty={dirty}
										saving={saving}
										requiredInvalid={requiredInvalid}
										requiredMissing={requiredMissing}
										onDiscard={resetForm}
										onSave={() => {
											void saveChanges();
										}}
									/>
								) : null}
							</div>

							<aside className="min-w-0 lg:sticky lg:top-6">
								<InvoicePreview
									form={form}
									logoPreview={logoPreview}
									previewAddress={previewAddress}
									previewNumber={previewNumber}
									previewSymbol={previewSymbol}
									previewTerms={previewTerms}
									previewInitial={previewInitial}
								/>
							</aside>
						</div>
					) : null}

					{activeTab === "invoicing" ? (
						<div className="grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
							<div className="flex min-w-0 flex-col gap-8">
								<SettingsSection
									title="Defaults"
									sub="Currency and terms applied to every new invoice."
								>
									<div className="grid gap-5 sm:grid-cols-2">
										<FormField
											label="Default currency"
											error={errors.defaultCurrency}
										>
											<Input
												value={form.defaultCurrency}
												onChange={(event) =>
													updateField(
														"defaultCurrency",
														event.target.value.toUpperCase().slice(0, 3),
													)
												}
												aria-invalid={Boolean(errors.defaultCurrency)}
												className={`rounded-md bg-paper text-ink focus-visible:border-brand ${
													errors.defaultCurrency
														? "border-danger"
														: "border-rule"
												}`}
											/>
										</FormField>
										{/* Inlined rather than wrapped in FormField: the visible
										    "days" suffix needs a relative wrapper, and FormField
										    clones its direct child to attach the label id, which
										    would land on the wrapper instead of the input and break
										    the label→control association. */}
										<div>
											<label
												htmlFor="settings-payment-terms"
												className="mb-1.5 block text-xs font-medium text-ink-2"
											>
												Payment terms
											</label>
											<div className="relative">
												<Input
													id="settings-payment-terms"
													type="number"
													min={1}
													value={form.defaultPaymentTermsDays}
													onChange={(event) =>
														updateField(
															"defaultPaymentTermsDays",
															event.target.value,
														)
													}
													aria-invalid={Boolean(errors.defaultPaymentTermsDays)}
													className="rounded-md border-rule bg-paper pr-14 text-ink focus-visible:border-brand"
												/>
												<span
													aria-hidden="true"
													className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-[13px] text-ink-3"
												>
													days
												</span>
											</div>
											{errors.defaultPaymentTermsDays ? (
												<p
													role="alert"
													className="mt-1.5 text-[11.5px] text-danger"
												>
													{errors.defaultPaymentTermsDays}
												</p>
											) : (
												<p className="mt-1.5 text-[11.5px] text-ink-3">
													Due in {previewTerms} days, counted from the issue
													date.
												</p>
											)}
										</div>
									</div>
								</SettingsSection>

								<SettingsSection
									title="Invoice numbering"
									sub="Choose how invoice numbers are built."
								>
									<div className="flex flex-col gap-5">
										<div
											role="radiogroup"
											aria-label="Invoice naming"
											className="grid gap-3 sm:grid-cols-2"
										>
											<button
												type="button"
												role="radio"
												aria-checked={isPrefixMode}
												onClick={() =>
													updateField("invoiceNumberMode", "prefix")
												}
												className={`flex items-start gap-3 rounded-md border p-4 text-left text-sm transition-colors focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_var(--color-focus)] ${
													isPrefixMode
														? "border-brand bg-brand-soft text-ink"
														: "border-rule bg-paper text-ink-2 hover:border-ink-3/50"
												}`}
											>
												<span
													aria-hidden="true"
													className={`mt-0.5 grid size-[18px] flex-none place-items-center rounded-full border-[1.5px] ${
														isPrefixMode
															? "border-brand bg-brand"
															: "border-ink-3"
													}`}
												>
													{isPrefixMode ? (
														<span className="size-1.5 rounded-full bg-brand-ink" />
													) : null}
												</span>
												<span className="min-w-0">
													<span className="block font-semibold">
														Use invoice prefix
													</span>
													<span className="mt-0.5 block text-xs leading-5 text-ink-3">
														Keep generated numbers like INV-2026-000001.
													</span>
												</span>
											</button>
											<button
												type="button"
												role="radio"
												aria-checked={!isPrefixMode}
												onClick={() =>
													updateField("invoiceNumberMode", "business_name")
												}
												className={`flex items-start gap-3 rounded-md border p-4 text-left text-sm transition-colors focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_var(--color-focus)] ${
													!isPrefixMode
														? "border-brand bg-brand-soft text-ink"
														: "border-rule bg-paper text-ink-2 hover:border-ink-3/50"
												}`}
											>
												<span
													aria-hidden="true"
													className={`mt-0.5 grid size-[18px] flex-none place-items-center rounded-full border-[1.5px] ${
														!isPrefixMode
															? "border-brand bg-brand"
															: "border-ink-3"
													}`}
												>
													{!isPrefixMode ? (
														<span className="size-1.5 rounded-full bg-brand-ink" />
													) : null}
												</span>
												<span className="min-w-0">
													<span className="block font-semibold">
														Use business name
													</span>
													<span className="mt-0.5 block text-xs leading-5 text-ink-3">
														Build generated numbers from the business name.
													</span>
												</span>
											</button>
										</div>
										<div className="grid gap-5 sm:grid-cols-2">
											<FormField
												label="Invoice prefix"
												error={errors.invoiceNumberPrefix}
												hint="Only used when naming by invoice prefix."
											>
												<Input
													value={form.invoiceNumberPrefix}
													disabled={!isPrefixMode}
													data-tour="settings-invoice-number"
													onChange={(event) =>
														updateField(
															"invoiceNumberPrefix",
															event.target.value
																.toUpperCase()
																.replace(/[^A-Z0-9]/g, "")
																.slice(0, 12),
														)
													}
													className="rounded-md border-rule bg-paper text-ink focus-visible:border-brand disabled:opacity-50"
												/>
											</FormField>
											<FormField
												label="Next invoice number"
												error={errors.nextInvoiceSequence}
												hint={
													workspace?.numberingLocked
														? "Locked: your first invoice has been issued, so numbering is now managed automatically."
														: undefined
												}
											>
												<Input
													type="number"
													min={1}
													value={form.nextInvoiceSequence}
													disabled={workspace?.numberingLocked === true}
													onChange={(event) =>
														updateField(
															"nextInvoiceSequence",
															event.target.value,
														)
													}
													className="rounded-md border-rule bg-paper text-ink focus-visible:border-brand disabled:opacity-50"
												/>
											</FormField>
										</div>
										<div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-dashed border-rule bg-paper-2 px-4 py-3.5">
											<div>
												<p className="text-xs text-ink-3">
													Your next invoice will be numbered
												</p>
												<p className="mt-1 font-num text-[15px] font-semibold tabular-nums text-ink">
													{previewNumber}
												</p>
											</div>
											<StatusPill tone="ok">Live preview</StatusPill>
										</div>
									</div>
								</SettingsSection>

								<SettingsSection
									title="Payment details"
									sub="Where customers send money. Printed on every invoice."
								>
									<FormField
										label="Bank details"
										error={errors.paymentDetails}
										hint="Shown in the Pay to box at the bottom of each invoice."
									>
										<Textarea
											value={form.paymentDetails}
											onChange={(event) =>
												updateField("paymentDetails", event.target.value)
											}
											placeholder={
												"Bank Name: Zenith Bank\nAccount Name: Invoicly Studio\nAccount Number: 0123456789"
											}
											className="min-h-28 rounded-md border-rule bg-paper text-ink focus-visible:border-brand"
										/>
									</FormField>
								</SettingsSection>

								{!isViewer && !isReadOnly ? (
									<SaveBar
										dirty={dirty}
										saving={saving}
										requiredInvalid={requiredInvalid}
										requiredMissing={requiredMissing}
										onDiscard={resetForm}
										onSave={() => {
											void saveChanges();
										}}
									/>
								) : null}
							</div>

							<aside className="min-w-0 lg:sticky lg:top-6">
								<InvoicePreview
									form={form}
									logoPreview={logoPreview}
									previewAddress={previewAddress}
									previewNumber={previewNumber}
									previewSymbol={previewSymbol}
									previewTerms={previewTerms}
									previewInitial={previewInitial}
								/>
							</aside>
						</div>
					) : null}

					{activeTab === "plan" ? (
						<div className="max-w-[840px]">
							<div className="flex flex-col gap-8">
								<SettingsSection
									title="Plan"
									sub={`Member since ${memberSince}`}
								>
									<PlanPanel />
								</SettingsSection>
								<MembersPanel canInvite={workspace?.role === "owner"} />
							</div>
						</div>
					) : null}

					{activeTab === "advanced" ? (
						<div className="max-w-[840px]">
							<div className="flex flex-col gap-8">
								<AiDraftingSettingsPanel />

								<SettingsSection
									title="Backup and tax notes"
									sub="Where your data lives, and what to confirm with your accountant."
								>
									<div className="grid gap-3 sm:grid-cols-2">
										<div className="flex gap-4 rounded-md border border-rule bg-paper-2 p-5">
											<span
												aria-hidden="true"
												className="grid size-10 flex-none place-items-center rounded-md border border-rule bg-paper text-brand-on-soft"
											>
												<Download className="h-[18px] w-[18px]" />
											</span>
											<div className="min-w-0">
												<p className="text-sm font-semibold text-ink">
													Your data is yours
												</p>
												<p className="mt-1 text-[13px] leading-5 text-ink-3">
													Export invoices as PDF or CSV anytime. Use Compliance
													exports for invoice CSV, tax summary CSV, and customer
													ledger CSV.
												</p>
												<Link
													to="/settings/compliance"
													className="mt-3 inline-flex items-center gap-1 text-[13px] font-semibold text-brand-on-soft"
												>
													Open Compliance
													<ArrowRight className="h-3.5 w-3.5" />
												</Link>
											</div>
										</div>
										<div className="flex gap-4 rounded-md border border-rule bg-paper-2 p-5">
											<span
												aria-hidden="true"
												className="grid size-10 flex-none place-items-center rounded-md border border-rule bg-paper text-brand-on-soft"
											>
												<Landmark className="h-[18px] w-[18px]" />
											</span>
											<div className="min-w-0">
												<p className="text-sm font-semibold text-ink">
													Tax disclaimer
												</p>
												<p className="mt-1 text-[13px] leading-5 text-ink-3">
													Invoicly helps structure invoice data for Nigerian
													finance workflows. Confirm VAT, WHT, and filing
													treatment with your accountant or tax advisor.
												</p>
											</div>
										</div>
									</div>
								</SettingsSection>

								<SettingsSection
									title="Danger zone"
									sub="Permanently remove this account."
									danger
									className="border-danger-line"
								>
									<div className="flex flex-wrap items-center justify-between gap-4">
										<p className="text-sm text-ink-3">
											This cannot be undone. Your workspace, invoices, clients,
											exports, reminders, sessions, and sign-in records will be
											permanently deleted.
										</p>
										<AlertDialog>
											<AlertDialogTrigger asChild>
												<Button
													type="button"
													variant="outline"
													className="h-10 rounded-md border-danger-line bg-transparent px-4 text-sm text-danger hover:bg-danger-soft"
												>
													<Trash2 className="mr-2 h-4 w-4" />
													Delete account
												</Button>
											</AlertDialogTrigger>
											<AlertDialogContent className="border-danger-line bg-paper-2 text-ink">
												<AlertDialogHeader>
													<AlertDialogTitle className="text-danger">
														Delete account?
													</AlertDialogTitle>
													<AlertDialogDescription className="text-ink-3">
														This cannot be undone. Your workspace, invoices,
														clients, exports, reminders, sessions, and sign-in
														records will be permanently deleted. Type{" "}
														{deleteKeyword ? (
															<strong className="font-semibold text-ink">
																{deleteKeyword}
															</strong>
														) : (
															"your business name"
														)}{" "}
														to confirm.
													</AlertDialogDescription>
												</AlertDialogHeader>
												<Input
													value={deleteConfirm}
													onChange={(event) =>
														setDeleteConfirm(event.target.value)
													}
													placeholder={deleteKeyword || "Business name"}
													aria-label={
														deleteKeyword
															? `Type ${deleteKeyword} to confirm account deletion`
															: "Type your business name to confirm account deletion"
													}
													autoComplete="off"
													className="rounded-md border-danger-line bg-paper text-ink placeholder:text-ink-3 focus-visible:border-danger-line"
												/>
												<AlertDialogFooter>
													<AlertDialogCancel
														disabled={deletingAccount}
														onClick={() => setDeleteConfirm("")}
														className="border-rule bg-transparent text-ink-2 hover:bg-paper-3"
													>
														Cancel
													</AlertDialogCancel>
													<AlertDialogAction
														disabled={!canDeleteAccount}
														onClick={(event) => {
															event.preventDefault();
															void handleDeleteAccount();
														}}
														className="bg-danger text-paper hover:bg-danger disabled:bg-paper-3 disabled:text-ink-3"
													>
														{deletingAccount ? "Deleting..." : "Delete account"}
													</AlertDialogAction>
												</AlertDialogFooter>
											</AlertDialogContent>
										</AlertDialog>
									</div>
								</SettingsSection>
							</div>
						</div>
					) : null}
				</>
			) : null}
		</div>
	);
}
