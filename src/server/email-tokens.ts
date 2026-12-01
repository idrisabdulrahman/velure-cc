/**
 * Shared brand tokens for Invoicly transactional emails.
 *
 * These are inline hex mirrors of the light `.hm` tokens in `src/styles.css`.
 * Email clients do not understand oklch or CSS custom properties, so the brand
 * colours are re-encoded as the same values the light marketing surface ships.
 *
 * One module so the customer invoice reminders and the account/billing emails
 * (Pro activation) can never drift apart on colour or type.
 */

export const T = {
	page: "#f4f4f2",
	paper: "#ffffff",
	paperSoft: "#fafaf9",
	rule: "#e5e3e0",
	ruleSoft: "#efedeb",
	ink: "#171412",
	ink2: "#57514b",
	ink3: "#7d766f",
	accent: "#e5483b",
	warn: "#b07508",
	warnSoft: "rgba(176,117,8,0.10)",
	danger: "#d2392d",
	dangerSoft: "rgba(210,57,45,0.08)",
	info: "#1f7fb8",
	infoSoft: "rgba(31,127,184,0.09)",
	ok: "#1f7a4d",
	okSoft: "rgba(31,122,77,0.09)",
} as const;

export const FONT_BODY =
	"-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
export const FONT_NUM =
	"'IBM Plex Sans Condensed',ui-monospace,SFMono-Regular,Menlo,monospace";
