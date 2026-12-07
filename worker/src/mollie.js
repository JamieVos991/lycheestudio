// Betaallinks via Mollie: bij elke factuur een link waarmee de klant direct online betaalt.
// Is de betaling binnen, dan roept Mollie /mollie aan en gaat de factuur vanzelf op betaald.
// Zonder MOLLIE_API_KEY (geheim) gebeurt er niets en gaan facturen zoals altijd, met alleen het IBAN.
import { vandaag } from "./tijd.js";

// MOLLIE_API alleen voor lokaal testen tegen een nagebootste Mollie (wrangler dev --var)
const api = (env) => env.MOLLIE_API ?? "https://api.mollie.com/v2";

async function mollie(env, pad, opties = {}) {
	const res = await fetch(`${api(env)}${pad}`, {
		...opties,
		headers: { Authorization: `Bearer ${env.MOLLIE_API_KEY}`, "Content-Type": "application/json" },
	});
	if (!res.ok) throw new Error(`Mollie ${res.status}: ${await res.text()}`);
	return res.json();
}

// maakt de link; lukt dat niet, dan gaat de factuur gewoon zonder link de deur uit
export async function maakBetaallink(env, factuur, bedrijfsnaam) {
	if (!env.MOLLIE_API_KEY) return null;
	try {
		const link = await mollie(env, "/payment-links", {
			method: "POST",
			body: JSON.stringify({
				description: `Factuur ${factuur.nummer} ${bedrijfsnaam}`,
				amount: { currency: "EUR", value: (factuur.totaal / 100).toFixed(2) },
				webhookUrl: `${env.WORKER_ADRES}/mollie?factuur=${encodeURIComponent(factuur.nummer)}`,
			}),
		});
		return { id: link.id, url: link._links.paymentLink.href };
	} catch (fout) {
		console.error("betaallink maken mislukt, de factuur gaat zonder", fout);
		return null;
	}
}

// een verwijderde factuur hoort niet meer betaald te kunnen worden
export async function archiveerBetaallink(env, id) {
	if (!env.MOLLIE_API_KEY || !id) return;
	await mollie(env, `/payment-links/${id}`, { method: "PATCH", body: JSON.stringify({ archived: true }) }).catch((fout) =>
		console.error("betaallink archiveren mislukt", fout),
	);
}

// Mollie meldt dat er iets veranderd is. Wat er in het verzoek staat, wordt niet vertrouwd:
// de Worker vraagt zelf bij Mollie na of de betaallink van deze factuur betaald is.
export async function mollieWebhook(request, env) {
	const nummer = new URL(request.url).searchParams.get("factuur") ?? "";
	const rij = await env.DB.prepare("SELECT mollie_id, betaald_op FROM facturen WHERE nummer = ?1").bind(nummer).first();
	if (!env.MOLLIE_API_KEY || !rij?.mollie_id || rij.betaald_op) return new Response("ok");
	const link = await mollie(env, `/payment-links/${rij.mollie_id}`); // mislukt dit, dan probeert Mollie het later opnieuw
	if (link.paidAt) {
		await env.DB.prepare("UPDATE facturen SET betaald_op = ?1, betaald_via = 'mollie' WHERE nummer = ?2 AND betaald_op IS NULL")
			.bind(vandaag(new Date(link.paidAt)), nummer)
			.run();
	}
	return new Response("ok");
}
