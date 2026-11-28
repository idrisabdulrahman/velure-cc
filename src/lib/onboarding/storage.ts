/**
 * Per-user persistence for the driver.js onboarding surfaces.
 *
 * The tour flag and the checklist progress are keyed by the verified user id
 * (AGENTS §8: server-derived identity, never a client-supplied tenant id — this
 * value only names a local UI preference, it authorises nothing).
 *
 * Every helper tolerates a missing `window`/`localStorage` (SSR and private
 * modes) and a missing/empty user id, so callers never need to guard.
 */

export const TOUR_SEEN_KEY_PREFIX = "invoicly.onboarding.tour.seen";
export const CHECKLIST_PROGRESS_KEY_PREFIX = "invoicly.onboarding.checklist";
export const CHECKLIST_DISMISSED_KEY_PREFIX =
	"invoicly.onboarding.checklist.dismissed";

/** Minimal storage surface, so tests can pass a fake without a DOM. */
export type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		// Safari private mode and similar throw on access.
		return null;
	}
}

function read(key: string, storage: StorageLike | null): string | null {
	if (!storage) return null;
	try {
		return storage.getItem(key);
	} catch {
		return null;
	}
}

function write(key: string, value: string, storage: StorageLike | null): void {
	if (!storage) return;
	try {
		storage.setItem(key, value);
	} catch {
		// Quota or blocked storage: onboarding is best-effort, never fatal.
	}
}

export function tourSeenKey(userId: string): string {
	return `${TOUR_SEEN_KEY_PREFIX}.${userId}`;
}

export function hasSeenTour(
	userId: string | null | undefined,
	storage: StorageLike | null = defaultStorage(),
): boolean {
	if (!userId) return false;
	return read(tourSeenKey(userId), storage) === "1";
}

export function markTourSeen(
	userId: string | null | undefined,
	storage: StorageLike | null = defaultStorage(),
): void {
	if (!userId) return;
	write(tourSeenKey(userId), "1", storage);
}

export function checklistProgressKey(userId: string): string {
	return `${CHECKLIST_PROGRESS_KEY_PREFIX}.${userId}`;
}

/** Completed checklist item ids for this user, or `[]` when none/unreadable. */
export function readChecklistProgress(
	userId: string | null | undefined,
	storage: StorageLike | null = defaultStorage(),
): string[] {
	if (!userId) return [];
	const raw = read(checklistProgressKey(userId), storage);
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed)
			? parsed.filter((id): id is string => typeof id === "string")
			: [];
	} catch {
		return [];
	}
}

export function writeChecklistProgress(
	userId: string | null | undefined,
	completed: readonly string[],
	storage: StorageLike | null = defaultStorage(),
): void {
	if (!userId) return;
	write(checklistProgressKey(userId), JSON.stringify([...completed]), storage);
}

export function isChecklistDismissed(
	userId: string | null | undefined,
	storage: StorageLike | null = defaultStorage(),
): boolean {
	if (!userId) return false;
	return read(`${CHECKLIST_DISMISSED_KEY_PREFIX}.${userId}`, storage) === "1";
}

export function markChecklistDismissed(
	userId: string | null | undefined,
	storage: StorageLike | null = defaultStorage(),
): void {
	if (!userId) return;
	write(`${CHECKLIST_DISMISSED_KEY_PREFIX}.${userId}`, "1", storage);
}
