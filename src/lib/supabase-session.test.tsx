// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useSupabaseSession } from "./supabase-session";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	document.body.innerHTML = "";
});

function stubClientEnv() {
	// The hook builds a real supabase-js client only when these are present;
	// without them every render would return `client: null` for the wrong
	// reason and the expiry assertion would prove nothing.
	vi.stubEnv("VITE_SUPABASE_URL", "https://project.supabase.co");
	vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
}

async function flush() {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(0);
	});
	for (let i = 0; i < 10; i += 1) {
		await act(async () => {
			await Promise.resolve();
		});
	}
}

function mountProbe(userId = "user-1") {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	const queryClient = new QueryClient();
	function Probe() {
		const { invoiclyUserId, client, sessionExpired } =
			useSupabaseSession(userId);
		return (
			<span
				data-testid="probe"
				data-ready={client ? "ready" : "none"}
				data-expired={sessionExpired ? "yes" : "no"}
			>
				{invoiclyUserId}
			</span>
		);
	}
	const render = () =>
		root.render(
			<QueryClientProvider client={queryClient}>
				<Probe />
			</QueryClientProvider>,
		);
	const probe = () =>
		document.querySelector('[data-testid="probe"]') as HTMLElement;
	return {
		render,
		probe,
		unmount: async () => {
			await act(async () => root.unmount());
			queryClient.clear();
		},
		queryData: () =>
			queryClient.getQueryData<{ accessToken: string }>([
				"supabase-session",
				userId,
			]),
	};
}

it("renews the Supabase JWT before the server's 5 minute expiry", async () => {
	vi.useFakeTimers();
	stubClientEnv();
	const fetchSession = vi.fn().mockImplementation(async () =>
		Response.json({
			ok: true,
			accessToken: `token-${fetchSession.mock.calls.length}`,
			expiresAt: Math.floor(Date.now() / 1000) + 5 * 60,
			invoiclyUserId: "user-1",
		}),
	);
	vi.stubGlobal("fetch", fetchSession);
	const view = mountProbe();
	await act(async () => {
		view.render();
	});
	await flush();
	expect(fetchSession).toHaveBeenCalledTimes(1);
	expect(view.probe().dataset.ready).toBe("ready");

	await act(async () => {
		await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
	});
	await flush();
	expect(fetchSession).toHaveBeenCalledTimes(2);
	expect(view.queryData()?.accessToken).toBe("token-2");

	await view.unmount();
});

it("drops the cached client when the bridge reports the session gone", async () => {
	vi.useFakeTimers();
	stubClientEnv();
	const fetchSession = vi
		.fn()
		.mockResolvedValueOnce(
			Response.json({
				ok: true,
				accessToken: "token-1",
				expiresAt: Math.floor(Date.now() / 1000) + 5 * 60,
				invoiclyUserId: "user-1",
			}),
		)
		// After a sign-out elsewhere, the bridge answers 401.
		.mockResolvedValue(
			Response.json(
				{ ok: false, error: "No authenticated session." },
				{ status: 401 },
			),
		);
	vi.stubGlobal("fetch", fetchSession);
	const view = mountProbe();
	await act(async () => {
		view.render();
	});
	await flush();
	expect(view.probe().dataset.ready).toBe("ready");
	expect(view.probe().dataset.expired).toBe("no");

	// Advance past the re-mint and the query's one retry so the 401 settles.
	await act(async () => {
		await vi.advanceTimersByTimeAsync(4 * 60 * 1000 + 10_000);
	});
	await flush();
	// A failed mint (401) must not leave the previous token usable.
	expect(view.probe().dataset.expired).toBe("yes");
	expect(view.probe().dataset.ready).toBe("none");

	await view.unmount();
});
