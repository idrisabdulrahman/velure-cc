import type { Supabase } from "#/server/data/workspaces";

/**
 * M5 — the per-workspace AI drafting opt-in (default off, reversible).
 *
 * The column `public.workspaces.ai_drafting_opt_in` (migration
 * `20261204000004`) is the single stored flag. The route that writes it first
 * resolves the workspace OWNER from the verified session, so a plain member
 * cannot turn the feature on or off.
 */

/** The exact copy shown when a workspace has not opted in. */
export const AI_DRAFTING_DISABLED_MESSAGE =
	"AI drafting is off for this workspace.";

/** Read the stored opt-in. A missing row or a non-boolean fails closed to off. */
export async function readAiDraftingOptIn(
	client: Supabase,
	workspaceId: string,
): Promise<boolean> {
	const { data, error } = await client
		.from("workspaces")
		.select("ai_drafting_opt_in")
		.eq("id", workspaceId)
		.maybeSingle();
	if (error) throw error;
	return data?.ai_drafting_opt_in === true;
}

/** Persist the opt-in. RLS scopes the write; the caller enforces owner-only. */
export async function setAiDraftingOptIn(
	client: Supabase,
	workspaceId: string,
	enabled: boolean,
): Promise<void> {
	const { error } = await client
		.from("workspaces")
		.update({ ai_drafting_opt_in: enabled })
		.eq("id", workspaceId);
	if (error) throw error;
}
