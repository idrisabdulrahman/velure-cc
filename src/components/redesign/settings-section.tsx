import type { ReactNode } from "react";
import { cn } from "#/lib/utils.ts";

export interface SettingsSectionProps {
	/** Section title, rendered outside the card (reference `.sec-h h2`). */
	title: string;
	/** Optional one-line sub, muted, under the title. */
	sub?: string;
	/** Optional trailing controls on the header row. */
	actions?: ReactNode;
	children: ReactNode;
	/** Extra classes for the card itself (e.g. the danger tint). */
	className?: string;
	/** Tint the title and, via `className`, the card for a destructive section. */
	danger?: boolean;
}

/**
 * Settings section — heading above a bordered card, matching the reference
 * `design/Invoicly General Settings Redesign.html` (`.sec` + `.card`). This is
 * the General-settings sibling of `Panel`: `Panel` keeps its header *inside* the
 * card, which is the workbench convention everywhere else; the reference's
 * settings sections put the heading outside. Kept local rather than changing
 * `Panel`, which ~40 other pages depend on.
 */
export function SettingsSection({
	title,
	sub,
	actions,
	children,
	className,
	danger,
}: SettingsSectionProps) {
	return (
		<section className="flex min-w-0 flex-col gap-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<h2
						className={cn(
							"text-[16px] font-semibold tracking-[-0.01em]",
							danger ? "text-danger" : "text-ink",
						)}
					>
						{title}
					</h2>
					{sub ? <p className="mt-1 text-[13px] text-ink-3">{sub}</p> : null}
				</div>
				{actions ? (
					<div className="flex flex-none items-center gap-2">{actions}</div>
				) : null}
			</div>
			<div
				className={cn(
					"rounded-lg border border-rule bg-paper p-5 sm:p-6",
					className,
				)}
			>
				{children}
			</div>
		</section>
	);
}
