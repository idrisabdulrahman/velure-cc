import { z } from "zod";
import { logServerEvent } from "#/server/observability";

/**
 * M5 — AI drafting, server-side only.
 *
 * This module is the whole trust boundary for AI drafting. It owns:
 *
 *   1. the **issued-document refusal** (`assertAiDraftable`) — a stable code,
 *      decided before any provider call;
 *   2. the **strict output parse** (`parseDraftSuggestions`) — every field is
 *      validated and anything malformed is discarded, never applied;
 *   3. the **smallest Workers AI adapter** (`resolveAiDraftProvider`) — the
 *      binding is read lazily from `globalThis.__env__.AI` (Nitro's Cloudflare
 *      preset), exactly like `password-hasher-binding.ts`, so this module stays
 *      importable in plain Node where no binding exists;
 *   4. **graceful degradation**: a missing binding, an allowance-exhausted
 *      binding, or any provider failure becomes one typed `AI`DRAFTING_
 *      UNAVAILABLE` error, never a silent or stale figure.
 *
 * What AI may return is deliberately narrow: proposed line-item *inputs* —
 * name, quantity (major units, up to 3 decimals), unit price (major units),
 * optional unit and VAT category. It can never return an invoice total, a tax
 * amount, a ledger figure, an invoice number or a compliance field: the output
 * schema has no such key and unknown keys are stripped. The deterministic tax
 * engine (`src/features/tax/calculate.ts`) computes every amount on save and
 * remains the money authority (`AGENTS.md` §9, `STRATEGY.md` *Honesty*).
 */

/** Provider id recorded as provenance and sent nowhere else. */
export const AI_DRAFT_PROVIDER = "workers-ai";

/**
 * The smallest current text-generation model on Workers AI.
 *
 * `@cf/meta/llama-3.2-1b-instruct` was deprecated on 2026-11-20, which made
 * every draft fail with `AiError 5028`. The 8B FP8 model is the closest
 * still-supported small model (cheap per Neuron on the free plan). Change this
 * one constant to move to a larger model if drafting quality is not acceptable.
 */
export const AI_DRAFT_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";

/**
 * Tried if the primary model is retired or errors. Model ids get deprecated on
 * a schedule (llama-3.2-1b died on 2026-11-20 and took drafting down with it),
 * so a second current model keeps the feature alive across a deprecation.
 */
export const AI_DRAFT_FALLBACK_MODEL =
	"@cf/meta/llama-3.3-70b-instruct-fp8-fast";

/** Hard cap on suggestions returned in one response. */
export const AI_DRAFT_MAX_SUGGESTIONS = 25;

/** Hard cap on the operator's instruction, so the request body stays small. */
export const AI_DRAFT_MAX_PROMPT_CHARS = 1000;

/** Stable error codes a route and the UI key off, never the message text. */
export const AI_DRAFT_ISSUED_CODE = "AI_DRAFT_ISSUED" as const;
export const AI_DRAFT_UNAVAILABLE_CODE = "AI_DRAFTING_UNAVAILABLE" as const;
export const AI_DRAFT_DISABLED_CODE = "AI_DRAFTING_DISABLED" as const;
export const AI_DRAFT_INVALID_CODE = "AI_DRAFT_INVALID_INPUT" as const;

export type AiDraftVatCategory = "standard" | "zero_rated" | "exempt";

/** One AI suggestion: a proposed line-item *input*, never a computed amount. */
export type AiDraftSuggestion = {
	/** Stable id for labelling and individual undo in the UI. */
	id: string;
	name: string;
	quantity: number;
	price: number;
	unit?: string;
	vatCategory: AiDraftVatCategory;
	provenance: {
		source: "ai";
		provider: string;
		model: string;
		generatedAt: string;
	};
};

export type AiDraftResult = {
	provider: string;
	model: string;
	generatedAt: string;
	suggestions: AiDraftSuggestion[];
	/** Items the model returned that failed validation and were discarded. */
	discarded: number;
	/** True when the model's response could not be parsed as the expected shape. */
	parseFailed: boolean;
};

/** The draft's own content that may be sent to the model. Nothing else. */
export type AiDraftContext = {
	prompt: string;
	currency: string;
	customerName?: string | null;
	documentType?: string | null;
	existingLineItems?: readonly { name: string }[];
};

/** A provider is a single, replaceable call. Tests inject a mock. */
export type AiDraftProvider = {
	provider: string;
	model: string;
	generate: (input: { system: string; user: string }) => Promise<unknown>;
};

/** Raised when the target document is not a draft. Carries a stable code. */
export class AiDraftIssuedError extends Error {
	readonly code = AI_DRAFT_ISSUED_CODE;
	constructor(
		message = "AI can only draft on a draft document. This document has already been issued.",
	) {
		super(message);
		this.name = "AiDraftIssuedError";
	}
}

/** Raised when no provider is bound, the allowance is spent, or the call fails. */
export class AiDraftUnavailableError extends Error {
	readonly code = AI_DRAFT_UNAVAILABLE_CODE;
	constructor(
		message = "AI drafting is temporarily unavailable. Try again later.",
	) {
		super(message);
		this.name = "AiDraftUnavailableError";
	}
}

/**
 * Refuse anything that is not an editable draft, server-side.
 *
 * `status` is the derived status (`getDerivedInvoiceStatus`); `issued` is
 * `isInvoiceIssued`. Either being true refuses the call. This runs before any
 * provider call, so an issued invoice never reaches a model.
 */
export function assertAiDraftable(input: {
	issued: boolean;
	status: string;
}): void {
	if (input.issued || input.status !== "draft") {
		throw new AiDraftIssuedError();
	}
}

const SUGGESTION_SCHEMA = z.object({
	name: z.string().trim().min(1).max(200),
	// Quantities are decimals up to 3 places; reject zero, negatives and junk.
	quantity: z.number().finite().positive().max(1_000_000),
	// Major units, matching `InvoiceLineItem.price`. The tax engine converts.
	price: z.number().finite().nonnegative().max(1_000_000_000),
	unit: z.string().trim().max(40).optional(),
	vatCategory: z.enum(["standard", "zero_rated", "exempt"]).optional(),
});

const OUTPUT_SCHEMA = z.object({
	lineItems: z.array(z.unknown()).max(100),
});

/**
 * Normalize whatever the provider returned into the JSON shape we validate.
 * Workers AI text generation answers with `{ response: "<text>" }`, but a test
 * double or a future provider may hand back a string or the object directly.
 * Anything else returns `null`, which fails the parse and yields no suggestion.
 */
function parseJsonText(text: string): unknown {
	const trimmed = text.trim();
	// Models often wrap JSON in a ```json … ``` fence; unwrap before parsing.
	const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
	const body = fenced ? fenced[1].trim() : trimmed;
	try {
		return JSON.parse(body);
	} catch {
		return null;
	}
}

function extractOutput(raw: unknown): unknown {
	if (typeof raw === "string") {
		return parseJsonText(raw);
	}
	if (raw && typeof raw === "object") {
		const record = raw as Record<string, unknown>;
		if (typeof record.response === "string") {
			return parseJsonText(record.response);
		}
		// OpenAI-compatible chat shape (newer Workers AI models return
		// `{ choices: [{ message: { content } }] }` instead of `{ response }`).
		const choices = record.choices;
		if (Array.isArray(choices) && choices.length > 0) {
			const content = (choices[0] as { message?: { content?: unknown } })
				?.message?.content;
			if (typeof content === "string" && content.trim()) {
				return parseJsonText(content);
			}
		}
		return raw;
	}
	return null;
}

/**
 * Validate the model output. Every item is parsed independently and invalid
 * items are DISCARDED — never repaired, never applied. A response that is not
 * the expected object yields no suggestions at all.
 */
export function parseDraftSuggestions(input: {
	raw: unknown;
	now?: number;
	idFactory?: () => string;
}): Pick<AiDraftResult, "suggestions" | "discarded" | "parseFailed"> {
	const now = input.now ?? Date.now();
	const idFactory = input.idFactory ?? (() => crypto.randomUUID());
	const generatedAt = new Date(now).toISOString();
	const normalized = extractOutput(input.raw);
	const parsed = OUTPUT_SCHEMA.safeParse(normalized);
	if (!parsed.success) {
		return { suggestions: [], discarded: 0, parseFailed: true };
	}

	const suggestions: AiDraftSuggestion[] = [];
	let discarded = 0;
	for (const item of parsed.data.lineItems) {
		const itemParsed = SUGGESTION_SCHEMA.safeParse(item);
		if (!itemParsed.success || suggestions.length >= AI_DRAFT_MAX_SUGGESTIONS) {
			discarded += 1;
			continue;
		}
		const value = itemParsed.data;
		const unit = value.unit?.trim();
		suggestions.push({
			id: `ai-${idFactory()}`,
			name: value.name,
			quantity: value.quantity,
			price: value.price,
			unit: unit ? unit : undefined,
			vatCategory: value.vatCategory ?? "standard",
			provenance: {
				source: "ai",
				provider: AI_DRAFT_PROVIDER,
				model: AI_DRAFT_MODEL,
				generatedAt,
			},
		});
	}
	return { suggestions, discarded, parseFailed: false };
}

/**
 * Build the prompt. Only the draft's own content is included (`AGENTS.md` §10:
 * minimal data). The system prompt forbids totals, numbering and compliance
 * fields explicitly; the parse discards them if the model ignores that.
 */
export function buildAiDraftPrompt(context: AiDraftContext): {
	system: string;
	user: string;
} {
	const system = [
		"You draft invoice line items for a Nigerian small business.",
		"Return ONLY a JSON object with a single key `lineItems`.",
		'Each item is: {"name": string, "quantity": number, "price": number, "unit"?: string, "vatCategory"?: "standard"|"zero_rated"|"exempt"}.',
		"`price` is the unit price in major units of the invoice currency.",
		"Never include totals, subtotals, tax amounts, discount amounts, invoice numbers, dates or any compliance field.",
		"Do not add keys other than the ones listed. Return no prose.",
		"If a unit price is not stated, propose a plausible one in the invoice currency.",
		"Always return at least one item when the instruction describes something billable.",
	].join(" ");
	const existing = (context.existingLineItems ?? [])
		.map((item) => item.name.trim())
		.filter(Boolean)
		.slice(0, 20);
	const user = [
		`Instruction: ${context.prompt.trim()}`,
		`Invoice currency: ${context.currency}`,
		context.customerName?.trim()
			? `Customer: ${context.customerName.trim()}`
			: null,
		context.documentType ? `Document type: ${context.documentType}` : null,
		existing.length
			? `Existing line items: ${existing.join("; ")}`
			: "There are no line items yet.",
	].filter(Boolean);
	return { system, user: user.join("\n") };
}

/**
 * Call the provider, parse strictly, and record the outcome. A provider failure
 * (including an exhausted free allowance) is one typed `UNAVAILABLE` error so
 * the caller can degrade with a clear message instead of a stale figure.
 */
export async function generateDraftSuggestions(input: {
	context: AiDraftContext;
	provider: AiDraftProvider;
	now?: number;
	idFactory?: () => string;
}): Promise<AiDraftResult> {
	const now = input.now ?? Date.now();
	const generatedAt = new Date(now).toISOString();
	const { system, user } = buildAiDraftPrompt(input.context);

	let raw: unknown;
	try {
		raw = await input.provider.generate({ system, user });
	} catch (error) {
		logServerEvent("warn", "ai.draft_provider_failed", {
			provider: input.provider.provider,
			model: input.provider.model,
			reason: error instanceof Error ? error.name : "unknown",
			message: error instanceof Error ? error.message : String(error),
		});
		throw new AiDraftUnavailableError();
	}

	const parsed = parseDraftSuggestions({
		raw,
		now,
		idFactory: input.idFactory,
	});
	if (parsed.parseFailed) {
		logServerEvent("warn", "ai.draft_parse_failed", {
			provider: input.provider.provider,
			model: input.provider.model,
		});
	} else if (parsed.discarded > 0) {
		logServerEvent("warn", "ai.draft_items_discarded", {
			provider: input.provider.provider,
			model: input.provider.model,
			discarded: parsed.discarded,
		});
	}

	return {
		provider: input.provider.provider,
		model: input.provider.model,
		generatedAt,
		...parsed,
	};
}

/** The minimal shape of the Workers AI binding this module uses. */
export type WorkersAiBinding = {
	run: (
		model: string,
		inputs: Record<string, unknown>,
		options?: Record<string, unknown>,
	) => Promise<unknown>;
};

export function resolveWorkersAiBinding(
	env: Record<string, unknown> | undefined = (
		globalThis as { __env__?: Record<string, unknown> }
	).__env__,
): WorkersAiBinding | null {
	const binding = env?.AI;
	if (!binding || typeof (binding as WorkersAiBinding).run !== "function") {
		return null;
	}
	return binding as WorkersAiBinding;
}

/**
 * Build the Workers AI provider, or `null` when no `ai` binding is present.
 * A `null` provider is NOT an error to log: on Node dev and in tests there is
 * deliberately no binding, and the route degrades to `UNAVAILABLE`.
 */
export function resolveAiDraftProvider(
	env?: Record<string, unknown>,
): AiDraftProvider | null {
	const binding = resolveWorkersAiBinding(env);
	if (!binding) return null;
	const input = ({ system, user }: { system: string; user: string }) => ({
		messages: [
			{ role: "system", content: system },
			{ role: "user", content: user },
		],
		max_tokens: 700,
		temperature: 0.2,
	});
	return {
		provider: AI_DRAFT_PROVIDER,
		model: AI_DRAFT_MODEL,
		generate: async (args) => {
			try {
				return await binding.run(AI_DRAFT_MODEL, input(args));
			} catch (error) {
				// A retired primary model must not take drafting down: try the
				// fallback once, logging that the switch happened.
				logServerEvent("warn", "ai.draft_model_fallback", {
					primary: AI_DRAFT_MODEL,
					fallback: AI_DRAFT_FALLBACK_MODEL,
					reason: error instanceof Error ? error.name : "unknown",
				});
				return binding.run(AI_DRAFT_FALLBACK_MODEL, input(args));
			}
		},
	};
}
