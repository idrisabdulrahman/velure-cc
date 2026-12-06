// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

import { useMinWidth } from "./use-min-width";

type Listener = () => void;

function installMatchMedia(initialMatches: boolean) {
	const listeners = new Set<Listener>();
	const media = {
		matches: initialMatches,
		media: "(min-width: 1024px)",
		onchange: null as null | Listener,
		addEventListener: (_type: string, listener: Listener) => {
			listeners.add(listener);
		},
		removeEventListener: (_type: string, listener: Listener) => {
			listeners.delete(listener);
		},
		addListener: (listener: Listener) => {
			listeners.add(listener);
		},
		removeListener: (listener: Listener) => {
			listeners.delete(listener);
		},
		dispatchEvent: () => false,
	};
	window.matchMedia = ((query: string) => {
		media.media = query;
		return media as unknown as MediaQueryList;
	}) as typeof window.matchMedia;
	return {
		set(next: boolean) {
			media.matches = next;
		},
		notify() {
			for (const listener of [...listeners]) listener();
		},
	};
}

function Probe() {
	const isDesktop = useMinWidth(1024);
	return <output>{`desktop:${isDesktop}`}</output>;
}

afterEach(() => {
	document.body.innerHTML = "";
});

describe("useMinWidth", () => {
	it("starts false, then follows the media query and its change events", async () => {
		const media = installMatchMedia(false);
		const container = document.createElement("div");
		document.body.append(container);
		const root = createRoot(container);
		await act(async () => {
			root.render(<Probe />);
		});
		// First paint is false on both server and client (hydration-safe).
		expect(container.textContent).toBe("desktop:false");

		await act(async () => {
			media.set(true);
			media.notify();
		});
		expect(container.textContent).toBe("desktop:true");

		await act(async () => {
			media.set(false);
			media.notify();
		});
		expect(container.textContent).toBe("desktop:false");

		await act(async () => root.unmount());
	});
});
