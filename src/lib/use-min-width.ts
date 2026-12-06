import { useEffect, useState } from "react";

/**
 * Tracks a `(min-width: Npx)` media query, SSR-safely.
 *
 * The first render (server and hydration) is always `false`, so the server HTML
 * and the client's first paint agree; the real value lands in an effect. Used by
 * the dashboard shell to decide whether the sidebar is an always-visible
 * desktop column or a collapsed off-canvas drawer that must be `inert`.
 */
export function useMinWidth(px: number): boolean {
	const [matches, setMatches] = useState(false);

	useEffect(() => {
		if (typeof window === "undefined" || !window.matchMedia) return;
		const query = window.matchMedia(`(min-width: ${px}px)`);
		const update = () => setMatches(query.matches);
		update();
		query.addEventListener("change", update);
		return () => query.removeEventListener("change", update);
	}, [px]);

	return matches;
}
