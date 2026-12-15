import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
	markUserOnboarding,
	readUserOnboarding,
} from "#/server/data/onboarding";
import { serverScopedClient } from "#/server/delivery-gate";
import { getInvoiceUserContext } from "#/server/invoice-repository";
import { withRequestObservability } from "#/server/observability";

/**
 * GET/POST /api/onboarding — the durable per-user onboarding state.
 *
 * Identity comes from the verified session; the read/write runs through the
 * service-role client (the table has no client grants). GET returns whether the
 * guided tour has been shown and whether the "Get started" checklist was
 * dismissed, so the client stops re-prompting an established account on a fresh
 * browser. POST records either flag.
 */

const bodySchema = z.object({
	tourSeen: z.boolean().optional(),
	checklistDismissed: z.boolean().optional(),
});

export const getHandler = withRequestObservability(
	async (_requestId: string, { request }: { request: Request }) => {
		const context = await getInvoiceUserContext(request);
		if (!context) {
			return Response.json(
				{ ok: false, error: "Authentication required." },
				{ status: 401 },
			);
		}
		const state = await readUserOnboarding(
			serverScopedClient(context.client),
			context.userId,
		);
		return Response.json({ ok: true, ...state });
	},
);

export const postHandler = withRequestObservability(
	async (_requestId: string, { request }: { request: Request }) => {
		const context = await getInvoiceUserContext(request);
		if (!context) {
			return Response.json(
				{ ok: false, error: "Authentication required." },
				{ status: 401 },
			);
		}
		let payload: z.infer<typeof bodySchema>;
		try {
			payload = bodySchema.parse(await request.json());
		} catch {
			return Response.json(
				{ ok: false, error: "Invalid request body." },
				{ status: 400 },
			);
		}
		if (payload.tourSeen !== true && payload.checklistDismissed !== true) {
			return Response.json(
				{ ok: false, error: "Nothing to record." },
				{ status: 400 },
			);
		}
		await markUserOnboarding(
			serverScopedClient(context.client),
			context.userId,
			{
				tourSeen: payload.tourSeen,
				checklistDismissed: payload.checklistDismissed,
			},
		);
		return Response.json({ ok: true });
	},
);

export const handlers = { GET: getHandler, POST: postHandler };

export const Route = createFileRoute("/api/onboarding")({
	server: { handlers },
});
