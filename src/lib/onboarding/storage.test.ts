import { describe, expect, it } from "vitest";
import {
	checklistProgressKey,
	hasSeenTour,
	isChecklistDismissed,
	markChecklistDismissed,
	markTourSeen,
	readChecklistProgress,
	type StorageLike,
	tourSeenKey,
	writeChecklistProgress,
} from "./storage";

function fakeStorage(initial: Record<string, string> = {}): StorageLike {
	const map = new Map(Object.entries(initial));
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => {
			map.set(key, value);
		},
	};
}

describe("onboarding storage", () => {
	it("remembers a seen tour per user, in isolation", () => {
		const storage = fakeStorage();

		expect(hasSeenTour("user-a", storage)).toBe(false);
		markTourSeen("user-a", storage);
		expect(hasSeenTour("user-a", storage)).toBe(true);
		expect(hasSeenTour("user-b", storage)).toBe(false);
		expect(storage.getItem(tourSeenKey("user-a"))).toBe("1");
	});

	it("never writes for a missing user id", () => {
		const storage = fakeStorage();

		expect(hasSeenTour(undefined, storage)).toBe(false);
		expect(hasSeenTour("", storage)).toBe(false);
		markTourSeen(null, storage);
		expect(storage.getItem(tourSeenKey(""))).toBeNull();
	});

	it("round-trips checklist progress and ignores junk", () => {
		const storage = fakeStorage();

		expect(readChecklistProgress("user-a", storage)).toEqual([]);
		writeChecklistProgress("user-a", ["create-invoice", "add-client"], storage);
		expect(readChecklistProgress("user-a", storage)).toEqual([
			"create-invoice",
			"add-client",
		]);
		expect(storage.getItem(checklistProgressKey("user-a"))).toBe(
			'["create-invoice","add-client"]',
		);

		const broken = fakeStorage({
			[checklistProgressKey("user-a")]: "{not json",
		});
		expect(readChecklistProgress("user-a", broken)).toEqual([]);

		const object = fakeStorage({
			[checklistProgressKey("user-a")]: '{"a":1}',
		});
		expect(readChecklistProgress("user-a", object)).toEqual([]);
	});

	it("remembers a dismissed checklist", () => {
		const storage = fakeStorage();

		expect(isChecklistDismissed("user-a", storage)).toBe(false);
		markChecklistDismissed("user-a", storage);
		expect(isChecklistDismissed("user-a", storage)).toBe(true);
		expect(isChecklistDismissed("user-b", storage)).toBe(false);
	});

	it("tolerates unavailable storage", () => {
		expect(hasSeenTour("user-a", null)).toBe(false);
		expect(() => markTourSeen("user-a", null)).not.toThrow();
		expect(readChecklistProgress("user-a", null)).toEqual([]);
		expect(isChecklistDismissed("user-a", null)).toBe(false);
	});
});
