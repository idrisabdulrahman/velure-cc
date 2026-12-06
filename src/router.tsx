import { createRouter as createTanStackRouter } from "@tanstack/react-router";
import { getContext } from "./integrations/tanstack-query/root-provider";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
	const router = createTanStackRouter({
		routeTree,

		context: getContext(),

		scrollRestoration: true,
		// Document-level view transitions crossfade the WHOLE page on every
		// navigation, which reads as a full reload and re-runs lazy route
		// chunks. Keep navigation instant; per-element motion lives in the
		// components that opt in.
		defaultViewTransition: false,
		defaultHashScrollIntoView: {
			behavior: "smooth",
			block: "start",
		},
		defaultPreload: "intent",
		// Keep hover/focus preloads warm for a minute so a click after hovering
		// reuses the already-loaded chunk + data instead of starting over.
		defaultPreloadStaleTime: 60_000,
	});

	return router;
}

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof getRouter>;
	}
}
