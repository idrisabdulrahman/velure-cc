import { useState } from "react";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "#/components/ui/sheet";
import { toast } from "#/components/ui/use-toast";
import { useUnifiedAuth } from "#/lib/auth-hook";
import { useSupabaseSession } from "#/lib/supabase-session";
import { useCanWrite } from "#/lib/use-entitlement";
import { createClient } from "#/server/data/clients";

/**
 * The first-run "Add a client" surface: the few fields needed to start invoicing,
 * opened as a sheet so the checklist can hand-hold without leaving the dashboard.
 *
 * It writes through the real server function and the same entitlement gate as
 * the full Clients page. The richer form (billing address, TIN, contacts) stays
 * on `/clients/new`; this is deliberately the short path.
 */
/**
 * Validate the quick-add fields. Name is required; email is optional but must
 * be well-formed when present (same rule as the full client form).
 */
export function validateQuickAddClient(input: {
	name: string;
	email: string;
}): { nameError: string; emailError: string; isValid: boolean } {
	const nameError = input.name.trim() ? "" : "Client name is required";
	const emailError = input.email.trim()
		? /^\S+@\S+\.\S+$/.test(input.email.trim())
			? ""
			: "Please enter a valid email"
		: "";
	return { nameError, emailError, isValid: !nameError && !emailError };
}

export function QuickAddClientSheet({
	open,
	onOpenChange,
	onCreated,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onCreated?: (clientId: string) => void;
}) {
	const authState = useUnifiedAuth();
	const userId = authState.data?.user?.id;
	const { client: supabaseClient } = useSupabaseSession(userId);
	const canMutate = useCanWrite();

	const [name, setName] = useState("");
	const [email, setEmail] = useState("");
	const [company, setCompany] = useState("");
	const [phone, setPhone] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [attemptedSubmit, setAttemptedSubmit] = useState(false);
	const [nameTouched, setNameTouched] = useState(false);

	const { nameError, emailError, isValid } = validateQuickAddClient({
		name,
		email,
	});
	const visibleNameError = attemptedSubmit || nameTouched ? nameError : "";
	const visibleEmailError = attemptedSubmit ? emailError : "";

	function reset() {
		setName("");
		setEmail("");
		setCompany("");
		setPhone("");
		setAttemptedSubmit(false);
		setNameTouched(false);
	}

	async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setAttemptedSubmit(true);
		if (!canMutate || !isValid || submitting || !supabaseClient || !userId)
			return;

		setSubmitting(true);
		try {
			const clientId = await createClient(supabaseClient, userId, {
				name: name.trim(),
				company: company.trim() || undefined,
				email: email.trim(),
				phone: phone.trim() || undefined,
				buyerType: "b2b",
				currency: "NGN",
				paymentTerms: "Net 14",
				favorite: false,
				status: "active",
				contact: {},
			});
			toast({
				title: "Client created",
				description: `${name.trim()} is now available in Clients.`,
				variant: "success",
			});
			reset();
			onCreated?.(clientId);
			onOpenChange(false);
		} catch (error) {
			toast({
				title: "Could not create client",
				description: error instanceof Error ? error.message : "Unknown error",
				variant: "error",
			});
		} finally {
			setSubmitting(false);
		}
	}

	const inputClass =
		"h-10 rounded-md border-rule bg-paper text-sm text-ink placeholder:text-ink-3 focus-visible:border-brand-line focus-visible:ring-0";

	return (
		<Sheet open={open} onOpenChange={onOpenChange}>
			<SheetContent
				side="right"
				contentClassName="w-full p-0 md:p-0 sm:max-w-[480px]"
				className="flex h-full min-h-0 flex-col border-rule bg-paper text-ink"
				title="Add a client"
			>
				<SheetHeader className="border-b border-rule px-6 py-5 text-left">
					<SheetTitle className="text-lg font-semibold text-ink">
						Add your first client
					</SheetTitle>
					<SheetDescription className="text-sm text-ink-3">
						Save the details once and reuse them on every invoice.
					</SheetDescription>
				</SheetHeader>

				<form
					onSubmit={onSubmit}
					className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5"
				>
					{!canMutate ? (
						<p className="rounded-md border border-warn-line bg-warn-soft px-3 py-2 text-xs leading-5 text-ink">
							Your free trial ended or you have reached the 10-invoice trial
							limit, so clients cannot be created. Reading and exports still
							work. Upgrade from Settings to resume.
						</p>
					) : null}

					<div data-tour="client-name" className="space-y-1.5">
						<Label className="text-xs text-ink-3">Client name *</Label>
						<Input
							value={name}
							onChange={(event) => setName(event.target.value)}
							onBlur={() => setNameTouched(true)}
							className={inputClass}
							placeholder="Client or business name"
							autoFocus
						/>
						{visibleNameError ? (
							<p className="text-xs text-danger">{visibleNameError}</p>
						) : null}
					</div>

					<div data-tour="client-email" className="space-y-1.5">
						<Label className="text-xs text-ink-3">Email</Label>
						<Input
							type="email"
							autoComplete="email"
							value={email}
							onChange={(event) => setEmail(event.target.value)}
							className={`${inputClass} ${visibleEmailError ? "border-danger" : ""}`}
							placeholder="Optional — needed only to email invoices"
						/>
						{visibleEmailError ? (
							<p className="text-xs text-danger">{visibleEmailError}</p>
						) : (
							<p className="text-xs text-ink-3">
								Optional. You can still share the public invoice link without
								it.
							</p>
						)}
					</div>

					<div className="grid gap-4 sm:grid-cols-2">
						<div className="space-y-1.5">
							<Label className="text-xs text-ink-3">Company</Label>
							<Input
								value={company}
								onChange={(event) => setCompany(event.target.value)}
								className={inputClass}
								placeholder="Company"
							/>
						</div>
						<div className="space-y-1.5">
							<Label className="text-xs text-ink-3">Phone</Label>
							<Input
								type="tel"
								inputMode="tel"
								autoComplete="tel"
								value={phone}
								onChange={(event) => setPhone(event.target.value)}
								className={inputClass}
								placeholder="+234 801 234 5678"
							/>
						</div>
					</div>

					<div className="mt-auto flex items-center justify-between gap-3 border-t border-rule pt-4">
						<Button
							type="button"
							variant="outline"
							onClick={() => onOpenChange(false)}
							className="h-10 rounded-md border-rule bg-transparent text-sm font-medium text-ink-2 hover:bg-paper-3 hover:text-ink"
						>
							Cancel
						</Button>
						<div data-tour="client-save">
							<Button
								type="submit"
								disabled={!isValid || submitting || !canMutate}
								className="h-10 rounded-md bg-brand-hi text-sm font-medium text-brand-ink hover:brightness-90 disabled:bg-brand-line disabled:text-ink-3"
							>
								{submitting ? "Saving..." : "Save client"}
							</Button>
						</div>
					</div>
				</form>
			</SheetContent>
		</Sheet>
	);
}
