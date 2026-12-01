import { lazy, Suspense, useEffect, useState } from "react";
import {
	type GuidedSheetFlow,
	OPEN_SHEET_EVENT,
	startFlowTour,
} from "#/lib/onboarding/tour-bus";

const LazyCreateInvoiceSheet = lazy(() =>
	import("#/features/invoices/components/create-invoice-sheet").then(
		(module) => ({ default: module.CreateInvoiceSheet }),
	),
);

const LazyQuickAddClientSheet = lazy(() =>
	import("#/components/clients/quick-add-client-sheet").then((module) => ({
		default: module.QuickAddClientSheet,
	})),
);

/**
 * Hosts the in-place first-run surfaces the "Get started" checklist can open
 * without navigating: the invoice composer sheet and the quick-add client sheet.
 *
 * Both are lazy so the dashboard shell never pays for the composer bundle until
 * a step is actually clicked. Once a sheet is open we ask the tour orchestrator
 * for the matching spotlight; that side retries until the sheet's anchors are
 * on screen, so a short paint delay is handled there.
 */
export function GuidedFlows() {
	const [flow, setFlow] = useState<GuidedSheetFlow | null>(null);

	useEffect(() => {
		const onOpen = (event: Event) => {
			const next = (event as CustomEvent<GuidedSheetFlow>).detail;
			if (next === "invoice" || next === "client") setFlow(next);
		};
		window.addEventListener(OPEN_SHEET_EVENT, onOpen);
		return () => window.removeEventListener(OPEN_SHEET_EVENT, onOpen);
	}, []);

	useEffect(() => {
		if (!flow) return;
		const timer = window.setTimeout(() => startFlowTour(flow), 350);
		return () => window.clearTimeout(timer);
	}, [flow]);

	const close = () => setFlow(null);

	return (
		<Suspense fallback={null}>
			{flow === "invoice" ? (
				<LazyCreateInvoiceSheet
					open
					onOpenChange={(open) => {
						if (!open) close();
					}}
					onCreated={close}
				/>
			) : null}
			{flow === "client" ? (
				<LazyQuickAddClientSheet
					open
					onOpenChange={(open) => !open && close()}
				/>
			) : null}
		</Suspense>
	);
}
