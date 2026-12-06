import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * H-4 contrast contract.
 *
 * There is no axe-core in this repo and jsdom cannot measure rendered colour,
 * so the WCAG contrast of the focus indicator, the filled primary button, the
 * status pills and the link/muted text is pinned against the token table in
 * `styles.css`. The token values are the single source every component reads,
 * so a regression here is the regression that matters.
 *
 * Values are converted from the declared CSS (oklch / hex) to sRGB and scored
 * with the WCAG 2.x relative-luminance formula. Thresholds: 4.5:1 for normal
 * text, 3:1 for a focus indicator / non-text component.
 */

// Comments are stripped first: several carry braces and token-like text, and
// the block finder below walks braces.
const css = readFileSync(
	fileURLToPath(new URL("./styles.css", import.meta.url)),
	"utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

type Rgb = [number, number, number];

function parseColor(raw: string): Rgb {
	const value = raw.trim();
	const oklch = value.match(/^oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+)\s*\)$/);
	if (oklch) {
		const L = Number(oklch[1]) / 100;
		const C = Number(oklch[2]);
		const h = (Number(oklch[3]) * Math.PI) / 180;
		const a = C * Math.cos(h);
		const b = C * Math.sin(h);
		const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
		const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
		const s_ = L - 0.0894841775 * a - 1.291485548 * b;
		const l = l_ ** 3;
		const m = m_ ** 3;
		const s = s_ ** 3;
		const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
		const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
		const bl = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
		const gamma = (x: number) =>
			x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
		return [gamma(r), gamma(g), gamma(bl)].map((x) =>
			Math.min(1, Math.max(0, x)),
		) as Rgb;
	}
	const hex = value.match(/^#([0-9a-fA-F]{6})$/);
	if (hex) {
		return [0, 2, 4].map(
			(i) => Number.parseInt(hex[1].slice(i, i + 2), 16) / 255,
		) as Rgb;
	}
	throw new Error(`Unsupported colour literal: ${value}`);
}

function luminance([r, g, b]: Rgb): number {
	const channel = (c: number) =>
		c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

/** The declaration block whose text contains `anchor`. */
function blockFor(anchor: string): string {
	const index = css.indexOf(anchor);
	if (index < 0) throw new Error(`Anchor not found in styles.css: ${anchor}`);
	const open = css.lastIndexOf("{", index);
	let depth = 0;
	for (let i = open; i < css.length; i += 1) {
		if (css[i] === "{") depth += 1;
		else if (css[i] === "}") {
			depth -= 1;
			if (depth === 0) return css.slice(open + 1, i);
		}
	}
	throw new Error(`Unterminated block for anchor: ${anchor}`);
}

function tokensFor(anchor: string): (name: string) => Rgb {
	const block = blockFor(anchor);
	const values = new Map<string, string>();
	for (const match of block.matchAll(/--(hm-[\w-]+):\s*([^;]+);/g)) {
		values.set(match[1], match[2]);
	}
	return (name: string) => {
		const raw = values.get(name);
		if (raw === undefined) throw new Error(`${anchor}: missing --${name}`);
		return parseColor(raw);
	};
}

const light = tokensFor("--hm-accent-on-soft: oklch(50% 0.2 27);");
const dark = tokensFor("--hm-accent-on-soft: oklch(78% 0.16 27);");
const marketing = tokensFor("--hm-focus: #e5483b;");

describe("H-4 focus indicator contrast (>=3:1)", () => {
	it("light workbench", () => {
		const focus = light("hm-focus");
		expect(contrast(focus, light("hm-paper"))).toBeGreaterThanOrEqual(3);
		expect(contrast(focus, light("hm-paper-2"))).toBeGreaterThanOrEqual(3);
	});

	it("dark workbench", () => {
		const focus = dark("hm-focus");
		expect(contrast(focus, dark("hm-paper"))).toBeGreaterThanOrEqual(3);
		expect(contrast(focus, dark("hm-paper-2"))).toBeGreaterThanOrEqual(3);
	});

	it("marketing scope is opaque and clears 3:1 on white", () => {
		expect(contrast(marketing("hm-focus"), [1, 1, 1])).toBeGreaterThanOrEqual(
			3,
		);
	});

	it("the outline rule uses the opaque token, not a low-alpha wash", () => {
		expect(css).toContain("outline: 2px solid var(--hm-focus);");
		expect(css).not.toContain(
			"outline: 2px solid color-mix(in oklab, var(--hm-accent) 38%, transparent)",
		);
	});
});

describe("H-4 filled primary button label contrast (>=4.5:1)", () => {
	it("light workbench", () => {
		expect(
			contrast(light("hm-accent-ink"), light("hm-accent-hi")),
		).toBeGreaterThanOrEqual(4.5);
	});

	it("dark workbench", () => {
		expect(
			contrast(dark("hm-accent-ink"), dark("hm-accent-hi")),
		).toBeGreaterThanOrEqual(4.5);
	});

	it("marketing", () => {
		expect(
			contrast(marketing("hm-accent-ink"), marketing("hm-accent-hi")),
		).toBeGreaterThanOrEqual(4.5);
	});

	it("the shared Button uses the darker fill token", () => {
		const button = readFileSync(
			fileURLToPath(new URL("./components/ui/button.tsx", import.meta.url)),
			"utf8",
		);
		expect(button).toContain("bg-brand-hi");
	});
});

describe("H-4 status pill text on its soft tint (>=4.5:1)", () => {
	it("light workbench", () => {
		const pairs: Array<[string, string]> = [
			["hm-warn", "hm-warn-soft"],
			["hm-info", "hm-info-soft"],
			["hm-danger", "hm-danger-soft"],
			["hm-ok", "hm-ok-soft"],
		];
		for (const [text, tint] of pairs) {
			expect(
				contrast(light(text), light(tint)),
				`${text} on ${tint}`,
			).toBeGreaterThanOrEqual(4.5);
		}
	});

	it("dark workbench", () => {
		const pairs: Array<[string, string]> = [
			["hm-warn", "hm-warn-soft"],
			["hm-info", "hm-info-soft"],
			["hm-danger", "hm-danger-soft"],
			["hm-ok", "hm-ok-soft"],
		];
		for (const [text, tint] of pairs) {
			expect(
				contrast(dark(text), dark(tint)),
				`${text} on ${tint}`,
			).toBeGreaterThanOrEqual(4.5);
		}
	});
});

describe("H-4 brand link / muted text on light surfaces (>=4.5:1)", () => {
	it("the darker link token clears every workbench surface", () => {
		const link = light("hm-accent-on-soft");
		for (const surface of [
			"hm-paper",
			"hm-paper-2",
			"hm-paper-3",
			"hm-info-soft",
			"hm-warn-soft",
			"hm-accent-soft",
		]) {
			expect(
				contrast(link, light(surface)),
				`link on ${surface}`,
			).toBeGreaterThanOrEqual(4.5);
		}
	});

	it("the dark workbench on-soft token clears its tint and raised paper", () => {
		const link = dark("hm-accent-on-soft");
		for (const surface of [
			"hm-accent-soft",
			"hm-paper",
			"hm-paper-2",
			"hm-paper-3",
		]) {
			expect(
				contrast(link, dark(surface)),
				`link on ${surface}`,
			).toBeGreaterThanOrEqual(4.5);
		}
	});

	it("the marketing on-soft token clears the surface ramp it sits on", () => {
		// The marketing soft tint is a 7% rgba wash over these surfaces, so the
		// composited background is lighter than paper-4 — testing the ramp is
		// the conservative bound.
		const link = marketing("hm-accent-on-soft");
		for (const surface of [
			"hm-paper",
			"hm-paper-2",
			"hm-paper-3",
			"hm-paper-4",
		]) {
			expect(
				contrast(link, marketing(surface)),
				`link on ${surface}`,
			).toBeGreaterThanOrEqual(4.5);
		}
	});
});

describe("H-4 muted ink-3 on raised surfaces (>=4.5:1)", () => {
	it("light workbench", () => {
		const muted = light("hm-ink-3");
		for (const surface of ["hm-paper", "hm-paper-2", "hm-paper-3"]) {
			expect(
				contrast(muted, light(surface)),
				`ink-3 on ${surface}`,
			).toBeGreaterThanOrEqual(4.5);
		}
	});

	it("dark workbench", () => {
		const muted = dark("hm-ink-3");
		for (const surface of ["hm-paper", "hm-paper-2", "hm-paper-3"]) {
			expect(
				contrast(muted, dark(surface)),
				`ink-3 on ${surface}`,
			).toBeGreaterThanOrEqual(4.5);
		}
	});

	it("marketing clears the whole surface ramp", () => {
		const muted = marketing("hm-ink-3");
		for (const surface of [
			"hm-paper",
			"hm-paper-2",
			"hm-paper-3",
			"hm-paper-4",
		]) {
			expect(
				contrast(muted, marketing(surface)),
				`ink-3 on ${surface}`,
			).toBeGreaterThanOrEqual(4.5);
		}
	});
});
