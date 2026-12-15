/**
 * Server sync for onboarding state (`/api/onboarding`).
 *
 * The tour-seen / checklist-dismissed flags used to live only in
 * localStorage, so a signed-in account on a fresh browser was prompted again.
 * The client reads this once before deciding to auto-start anything, and
 * writes through (fire-and-forget) when the tour is shown or the checklist is
 * dismissed, so any device knows.
 */

export type ServerOnboardingState = {
	tourSeen: boolean;
	checklistDismissed: boolean;
};

/** Reads the server record, or null when the request fails (fail open). */
export async function fetchOnboardingState(
	signal?: AbortSignal,
): Promise<ServerOnboardingState | null> {
	try {
		const response = await fetch("/api/onboarding", {
			credentials: "include",
			signal,
		});
		if (!response.ok) return null;
		const data = (await response.json()) as {
			ok?: boolean;
			tourSeenAt?: string | null;
			checklistDismissedAt?: string | null;
		};
		if (data.ok !== true) return null;
		return {
			tourSeen: Boolean(data.tourSeenAt),
			checklistDismissed: Boolean(data.checklistDismissedAt),
		};
	} catch {
		return null;
	}
}

async function push(patch: Partial<ServerOnboardingState>): Promise<void> {
	try {
		await fetch("/api/onboarding", {
			method: "POST",
			credentials: "include",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(patch),
		});
	} catch {
		// Onboarding is best-effort; a failed write must never break the page.
	}
}

export function pushTourSeen(): void {
	void push({ tourSeen: true });
}

export function pushChecklistDismissed(): void {
	void push({ checklistDismissed: true });
}
