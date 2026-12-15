import type { Supabase } from "#/server/data/workspaces";

/**
 * Durable per-user onboarding state (migration `20261215000000_user_onboarding`).
 *
 * The first-run tour and the "Get started" checklist used to record their state
 * only in browser localStorage, so an established account on a fresh browser was
 * asked again. These helpers are the server record: the client hydrates from
 * `readUserOnboarding` before deciding to auto-start, and writes through with
 * `markUserOnboarding`.
 *
 * Server-owned: callers pass a service-role client and a user id derived from
 * the verified session. The table has no client grants.
 */

export type UserOnboardingState = {
	/** When the guided tour was last shown, or null if never. */
	tourSeenAt: string | null;
	/** When the "Get started" checklist was dismissed, or null if never. */
	checklistDismissedAt: string | null;
};

const NEVER: UserOnboardingState = {
	tourSeenAt: null,
	checklistDismissedAt: null,
};

export async function readUserOnboarding(
	client: Supabase,
	userId: string,
): Promise<UserOnboardingState> {
	const { data, error } = await client
		.from("user_onboarding")
		.select("tour_seen_at, checklist_dismissed_at")
		.eq("user_id", userId)
		.maybeSingle();
	if (error) throw error;
	if (!data) return { ...NEVER };
	return {
		tourSeenAt: data.tour_seen_at ?? null,
		checklistDismissedAt: data.checklist_dismissed_at ?? null,
	};
}

/**
 * Records that the tour was shown and/or the checklist was dismissed. Upsert, so
 * the first write for a user creates the row. Only the requested flags are set;
 * a timestamp is never cleared.
 */
export async function markUserOnboarding(
	client: Supabase,
	userId: string,
	patch: { tourSeen?: boolean; checklistDismissed?: boolean },
): Promise<void> {
	const now = new Date().toISOString();
	const row: {
		user_id: string;
		updated_at: string;
		tour_seen_at?: string;
		checklist_dismissed_at?: string;
	} = { user_id: userId, updated_at: now };
	if (patch.tourSeen) row.tour_seen_at = now;
	if (patch.checklistDismissed) row.checklist_dismissed_at = now;
	const { error } = await client
		.from("user_onboarding")
		.upsert(row, { onConflict: "user_id" });
	if (error) throw error;
}
