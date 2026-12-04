import { describe, expect, it, vi } from "vitest";
import {
	AI_DRAFT_ISSUED_CODE,
	AI_DRAFT_UNAVAILABLE_CODE,
	AiDraftIssuedError,
	type AiDraftProvider,
	AiDraftUnavailableError,
	assertAiDraftable,
	buildAiDraftPrompt,
	generateDraftSuggestions,
	parseDraftSuggestions,
	resolveAiDraftProvider,
} from "./drafting";

/** Deterministic provider for assertions; no network, no live AI. */
function providerReturning(raw: unknown): AiDraftProvider {
	return {
		provider: "mock",
		model: "mock-model",
		generate: vi.fn(async () => raw),
	};
}

const VALID_OUTPUT = JSON.stringify({
	lineItems: [
		{
			name: "Logo design",
			quantity: 1,
			price: 150000,
			unit: "project",
			vatCategory: "standard",
		},
		{ name: "Hosting", quantity: 12, price: 2500, vatCategory: "zero_rated" },
	],
});

describe("M5 — strict AI draft parsing", () => {
	it("keeps valid suggestions with provenance and applies no computed amount", async () => {
		const result = await generateDraftSuggestions({
			context: { prompt: "Design work and a year of hosting", currency: "NGN" },
			provider: providerReturning({ response: VALID_OUTPUT }),
			now: Date.parse("2026-12-04T10:00:00.000Z"),
			idFactory: () => "s1",
		});

		expect(result.parseFailed).toBe(false);
		expect(result.discarded).toBe(0);
		expect(result.suggestions).toHaveLength(2);
		expect(result.suggestions[0]).toEqual({
			id: "ai-s1",
			name: "Logo design",
			quantity: 1,
			price: 150000,
			unit: "project",
			vatCategory: "standard",
			provenance: {
				source: "ai",
				provider: "workers-ai",
				model: expect.any(String),
				generatedAt: "2026-12-04T10:00:00.000Z",
			},
		});
		// A suggestion carries ONLY proposed inputs; never a total, tax amount,
		// invoice number or compliance field.
		expect(Object.keys(result.suggestions[0]).sort()).toEqual(
			[
				"id",
				"name",
				"price",
				"provenance",
				"quantity",
				"unit",
				"vatCategory",
			].sort(),
		);
	});

	it("strips totals, numbering and compliance fields the model tries to add", () => {
		const parsed = parseDraftSuggestions({
			raw: {
				lineItems: [
					{
						name: "Consulting",
						quantity: 2,
						price: 50000,
						vatCategory: "standard",
						// Forbidden fields a model might volunteer. None may survive.
						total: 100000,
						vatAmount: 7500,
						invoiceNumber: "INV-2026-0007",
						fiscalization: { status: "cleared" },
					},
				],
				total: 100000,
			},
			now: 0,
			idFactory: () => "s2",
		});

		expect(parsed.parseFailed).toBe(false);
		expect(parsed.suggestions).toHaveLength(1);
		expect(parsed.suggestions[0]).not.toHaveProperty("total");
		expect(parsed.suggestions[0]).not.toHaveProperty("vatAmount");
		expect(parsed.suggestions[0]).not.toHaveProperty("invoiceNumber");
		expect(parsed.suggestions[0]).not.toHaveProperty("fiscalization");
	});

	it("discards malformed output entirely, applying nothing", () => {
		const parsed = parseDraftSuggestions({
			raw: { response: "here are some line items for you" },
			now: 0,
		});
		expect(parsed.parseFailed).toBe(true);
		expect(parsed.suggestions).toEqual([]);
	});

	it("discards individually malformed items and keeps only the valid ones", () => {
		const parsed = parseDraftSuggestions({
			raw: {
				lineItems: [
					{ name: "Valid", quantity: 1, price: 1000 },
					{ name: "", quantity: 1, price: 1000 }, // empty name
					{ name: "Negative", quantity: -1, price: 1000 }, // bad quantity
					{ name: "Nope", quantity: 1, price: "lots" }, // wrong type
				],
			},
			now: 0,
			idFactory: () => "s3",
		});
		expect(parsed.parseFailed).toBe(false);
		expect(parsed.suggestions.map((s) => s.name)).toEqual(["Valid"]);
		expect(parsed.discarded).toBe(3);
	});

	it("caps the number of suggestions it returns", () => {
		const parsed = parseDraftSuggestions({
			raw: {
				lineItems: Array.from({ length: 40 }, (_, index) => ({
					name: `Item ${index}`,
					quantity: 1,
					price: 100,
				})),
			},
			now: 0,
			idFactory: () => "s4",
		});
		expect(parsed.suggestions).toHaveLength(25);
		expect(parsed.discarded).toBe(15);
	});
});

describe("M5 — issued documents are refused server-side", () => {
	it("refuses an issued document with a stable code", () => {
		expect(() => assertAiDraftable({ issued: true, status: "unpaid" })).toThrow(
			AiDraftIssuedError,
		);
		try {
			assertAiDraftable({ issued: true, status: "unpaid" });
		} catch (error) {
			expect((error as AiDraftIssuedError).code).toBe(AI_DRAFT_ISSUED_CODE);
		}
	});

	it.each([
		"unpaid",
		"paid",
		"overdue",
		"canceled",
		"scheduled",
		"partially-paid",
	])(
		"refuses a non-draft status (%s) even before the issued check",
		(status) => {
			expect(() => assertAiDraftable({ issued: false, status })).toThrow(
				AiDraftIssuedError,
			);
		},
	);

	it("allows a genuine draft", () => {
		expect(() =>
			assertAiDraftable({ issued: false, status: "draft" }),
		).not.toThrow();
	});
});

describe("M5 — graceful degradation", () => {
	it("maps an exhausted allowance or provider failure to UNAVAILABLE", async () => {
		const provider: AiDraftProvider = {
			provider: "workers-ai",
			model: "mock-model",
			generate: vi.fn(async () => {
				throw new Error("daily free allocation exhausted");
			}),
		};
		await expect(
			generateDraftSuggestions({
				context: { prompt: "anything", currency: "NGN" },
				provider,
			}),
		).rejects.toMatchObject({
			name: "AiDraftUnavailableError",
			code: AI_DRAFT_UNAVAILABLE_CODE,
		});
	});

	it("returns no provider when no Workers AI binding is present", () => {
		expect(resolveAiDraftProvider({})).toBeNull();
		expect(resolveAiDraftProvider(undefined)).toBeNull();
		expect(() => new AiDraftUnavailableError()).not.toThrow();
	});

	it("builds a provider from a bound Workers AI namespace", async () => {
		const run = vi.fn(async () => ({ response: VALID_OUTPUT }));
		const provider = resolveAiDraftProvider({ AI: { run } });
		expect(provider).not.toBeNull();
		await provider?.generate({ system: "s", user: "u" });
		expect(run).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({ messages: expect.any(Array) }),
		);
	});
});

describe("M5 — prompt stays minimal and forbids money fields", () => {
	it("includes only the draft's own content", () => {
		const { system, user } = buildAiDraftPrompt({
			prompt: "Two days of consulting",
			currency: "NGN",
			customerName: "Acme Ltd",
			documentType: "standard",
			existingLineItems: [{ name: "Retainer" }],
		});
		expect(system).toMatch(/Never include totals, subtotals, tax amounts/);
		expect(user).toContain("Acme Ltd");
		expect(user).toContain("Retainer");
		expect(user).not.toContain("payment_reference");
	});
});
