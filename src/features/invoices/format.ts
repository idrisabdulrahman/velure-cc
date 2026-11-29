import { formatNigerianDate } from "#/features/compliance/nigeria";

const CURRENCY_LOCALES: Record<string, string> = {
	USD: "en-US",
	GBP: "en-GB",
	NGN: "en-NG",
};

export function normalizeCurrencyCode(currency: string | null | undefined) {
	const normalized = currency?.trim().toUpperCase();
	return normalized && normalized.length === 3 ? normalized : "NGN";
}

export function resolveCurrencyLocale(currency: string | null | undefined) {
	const normalized = normalizeCurrencyCode(currency);
	return CURRENCY_LOCALES[normalized] ?? "en-NG";
}

type FormatMoneyOptions = {
	locale?: string;
	maximumFractionDigits?: number;
	currencyDisplay?: "symbol" | "code" | "narrowSymbol" | "name";
};

export function formatMoney(
	value: number,
	currency = "NGN",
	{
		locale,
		maximumFractionDigits = 2,
		currencyDisplay = normalizeCurrencyCode(currency) === "NGN"
			? "symbol"
			: "code",
	}: FormatMoneyOptions = {},
) {
	const safeValue = Number.isFinite(value) ? value : 0;
	const normalizedCurrency = normalizeCurrencyCode(currency);
	const formatted = new Intl.NumberFormat(
		locale ?? resolveCurrencyLocale(normalizedCurrency),
		{
			style: "currency",
			currency: normalizedCurrency,
			currencyDisplay,
			maximumFractionDigits,
		},
	).format(safeValue);

	return formatted.replace(/[\u00A0\u202F]/g, " ");
}

export function formatCompactMoney(value: number, currency = "NGN") {
	const absValue = Math.abs(value);
	const compact =
		absValue >= 1_000_000_000_000
			? { divisor: 1_000_000_000_000, suffix: "T" }
			: absValue >= 1_000_000_000
				? { divisor: 1_000_000_000, suffix: "B" }
				: absValue >= 1_000_000
					? { divisor: 1_000_000, suffix: "M" }
					: absValue >= 1_000
						? { divisor: 1_000, suffix: "K" }
						: null;

	if (!compact) {
		return formatMoney(value, currency, { maximumFractionDigits: 0 });
	}

	return `${formatMoney(value / compact.divisor, currency, {
		maximumFractionDigits: absValue >= compact.divisor * 10 ? 1 : 2,
	})}${compact.suffix}`;
}

export function formatInvoiceDate(
	value: string | number | Date,
	format: "iso" | "us" | "ng" = "ng",
) {
	// A stored date-only value is a calendar date, not an instant. Parsing it
	// with the local calendar parts keeps the printed day stable on any device
	// (REL-05: UTC-midnight dates otherwise show the previous day west of UTC).
	const isoCalendar =
		typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
			? value
			: null;
	const date = isoCalendar
		? (() => {
				const [year, month, day] = isoCalendar.split("-").map(Number);
				return new Date(year, month - 1, day);
			})()
		: value instanceof Date
			? value
			: typeof value === "number"
				? new Date(value)
				: new Date(value);

	if (Number.isNaN(date.getTime())) {
		return String(value);
	}

	if (format === "ng") {
		return formatNigerianDate(date);
	}

	if (format === "us") {
		return date.toLocaleDateString("en-US");
	}

	return isoCalendar ?? date.toISOString().slice(0, 10);
}
