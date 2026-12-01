type PricedLine = { quantity: number; price: number };

export function priceToKobo(value: string | number): number {
	const match = String(value)
		.replaceAll(",", "")
		.match(/^(-?)(\d*)(?:\.(\d*))?$/);
	if (!match || (!match[2] && !match[3])) return 0;
	const fraction = match[3] ?? "";
	const minor =
		BigInt(match[2] || "0") * 100n +
		BigInt(fraction.padEnd(2, "0").slice(0, 2) || "0") +
		(fraction.length > 2 && fraction[2] >= "5" ? 1n : 0n);
	const signed = match[1] ? -minor : minor;
	if (
		signed > BigInt(Number.MAX_SAFE_INTEGER) ||
		signed < BigInt(Number.MIN_SAFE_INTEGER)
	) {
		throw new RangeError("Price exceeds safe minor-unit range.");
	}
	return Number(signed);
}

/**
 * Quantities are decimals with up to three places (hours, metres, kilograms),
 * not whole numbers. They are scaled to integers before the line total is
 * computed so `quantity × price` never goes through binary floating point.
 */
const QUANTITY_SCALE = 1000n;

function quantityToScaled(value: number): bigint {
	if (!Number.isFinite(value) || value < 0) {
		throw new RangeError("Quantity must be a non-negative number.");
	}
	const scaled = BigInt(Math.round(value * Number(QUANTITY_SCALE)));
	if (scaled < 0n) {
		throw new RangeError("Quantity must be a non-negative number.");
	}
	return scaled;
}

export function lineTotalKobo({ quantity, price }: PricedLine): number {
	const scaledQuantity = quantityToScaled(quantity);
	const priceMinor = BigInt(priceToKobo(price));
	const product = scaledQuantity * priceMinor;
	const negative = product < 0n;
	const magnitude = negative ? -product : product;
	// Round half away from zero back to minor units.
	const rounded = (magnitude * 2n + QUANTITY_SCALE) / (QUANTITY_SCALE * 2n);
	const total = negative ? -rounded : rounded;
	if (
		total > BigInt(Number.MAX_SAFE_INTEGER) ||
		total < BigInt(Number.MIN_SAFE_INTEGER)
	) {
		throw new RangeError("Line total exceeds safe minor-unit range.");
	}
	return Number(total);
}

export function subtotalKobo(items: PricedLine[]): number {
	const total = items.reduce(
		(sum, item) => sum + BigInt(lineTotalKobo(item)),
		0n,
	);
	if (
		total > BigInt(Number.MAX_SAFE_INTEGER) ||
		total < BigInt(Number.MIN_SAFE_INTEGER)
	) {
		throw new RangeError("Subtotal exceeds safe minor-unit range.");
	}
	return Number(total);
}
