/**
 * Viewport visibility helpers for tour anchoring.
 *
 * The dashboard shell deliberately renders two variants of some controls (a
 * mobile-only hamburger and search button, the desktop sidebar) and hides the
 * rest with CSS. A tour must highlight whichever variant is actually on screen,
 * and skip the step entirely when neither is, rather than cutting a hole around
 * an off-canvas or `display:none` node.
 */

/** True when the element occupies on-screen space in the current viewport. */
export function isVisible(el: Element | null | undefined): boolean {
	if (!el) return false;
	if (!(el instanceof Element)) return false;

	const rect = el.getBoundingClientRect();
	if (rect.width <= 0 || rect.height <= 0) return false;

	const viewportWidth =
		typeof window === "undefined" ? rect.right : window.innerWidth;
	const viewportHeight =
		typeof window === "undefined" ? rect.bottom : window.innerHeight;

	// Reject off-canvas nodes (the sidebar is translated out on mobile) and
	// anything scrolled fully out of view.
	return (
		rect.right > 0 &&
		rect.bottom > 0 &&
		rect.left < viewportWidth &&
		rect.top < viewportHeight
	);
}

/** The first element matching `selector` that is currently visible, or null. */
export function firstVisible(
	selector: string,
	root: ParentNode | null = typeof document === "undefined" ? null : document,
): Element | null {
	if (!root) return null;
	for (const el of root.querySelectorAll(selector)) {
		if (isVisible(el)) return el;
	}
	return null;
}
