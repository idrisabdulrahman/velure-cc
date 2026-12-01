import { createHash } from "node:crypto";
import { Resend } from "resend";
import { renderWelcomeEmail } from "./account-emails";
import { logEmailDeliveryFailure } from "./email-delivery";
import { getServerEnv } from "./env";

export async function sendOnboardingEmail(user: {
	id: string;
	name?: string | null;
	email: string;
}) {
	const apiKey = getServerEnv("RESEND_API_KEY");
	const from = getServerEnv("RESEND_FROM_EMAIL");
	if (!apiKey || !from) {
		console.error(
			"Cannot send an onboarding email: RESEND_API_KEY or RESEND_FROM_EMAIL is missing.",
		);
		return;
	}

	const name = user.name?.trim() || "there";
	const appUrl = getServerEnv("SITE_URL") ?? "";
	const idempotencyKey = `onboarding-${createHash("sha256")
		.update(user.id)
		.digest("hex")}`;

	try {
		const message = await renderWelcomeEmail({ name, url: appUrl });
		const result = await new Resend(apiKey).emails.send(
			{
				from,
				to: user.email,
				subject: "Welcome to Invoicly",
				text: message.text,
				html: message.html,
				tags: [{ name: "source", value: "onboarding" }],
			},
			{ idempotencyKey },
		);
		if (result.error) throw result.error;
	} catch (error) {
		// The caller only needs to know the welcome mail did not go out; the
		// reason (key, sender or recipient) is logged here once, with the
		// Resend status code, so a sign-up log states it instead of echoing
		// only the provider's error name.
		logEmailDeliveryFailure("onboarding", error);
		throw error;
	}
}
