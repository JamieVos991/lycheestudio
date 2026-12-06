// Facturen van lychees.studio, draait als Cloudflare Worker en verstuurt via Resend.
// De cron draait op de 1e t/m 3e van de maand: elke actieve klant uit klanten.js krijgt één
// factuur per maand. Al verstuurde facturen worden overgeslagen, dus een mislukte dag wordt
// de volgende dag vanzelf opnieuw geprobeerd, zonder dubbele facturen.
// KV (FACTUREN) bewaart de factuurnummer-teller per jaar en welke facturen verstuurd zijn.
// De sleutel staat als geheim in Cloudflare (RESEND_API_KEY), niet in de code.
import { bedrijf, klanten } from "./klanten.js";
import { maakPdf } from "./pdf.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const geld = (centen) =>
	new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" }).format(centen / 100).replace(/\s/g, " ");
const datum = (d) =>
	new Intl.DateTimeFormat("nl-NL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Amsterdam" }).format(d);

// jaar, maand en periode volgens de Nederlandse klok
function deMaand(nu) {
	const delen = Object.fromEntries(
		new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", timeZone: "Europe/Amsterdam" })
			.formatToParts(nu)
			.map((d) => [d.type, d.value]),
	);
	const periode = new Intl.DateTimeFormat("nl-NL", { month: "long", year: "numeric", timeZone: "Europe/Amsterdam" }).format(nu);
	return { jaar: delen.year, sleutel: `${delen.year}-${delen.month}`, periode };
}

// halve gegevens horen niet op een factuur
function controleer() {
	for (const veld of ["naam", "email", "kvk", "btw", "iban"]) {
		if (!bedrijf[veld] || bedrijf[veld].includes("VUL IN")) throw new Error(`bedrijf.${veld} is niet ingevuld in klanten.js`);
	}
	const ids = new Set();
	for (const klant of klanten) {
		if (ids.has(klant.id)) throw new Error(`klant-id ${klant.id} komt twee keer voor`);
		ids.add(klant.id);
		if (!EMAIL.test(klant.email ?? "")) throw new Error(`klant ${klant.id} heeft geen geldig e-mailadres`);
		if (![0, 9, 21].includes(klant.btw)) throw new Error(`klant ${klant.id} heeft een onbekend btw-percentage`);
		if (!klant.regels?.length) throw new Error(`klant ${klant.id} heeft geen factuurregels`);
	}
}

function stelOp(klant, nummer, nu, periode, betaaltermijn) {
	const regels = klant.regels.map((r) => ({ omschrijving: r.omschrijving, centen: Math.round(r.bedrag * 100) }));
	const subtotaal = regels.reduce((som, r) => som + r.centen, 0);
	const btwBedrag = Math.round((subtotaal * klant.btw) / 100);
	return {
		nummer,
		klant,
		periode,
		regels,
		subtotaal,
		btw: klant.btw,
		btwBedrag,
		totaal: subtotaal + btwBedrag,
		datum: nu,
		vervaldatum: new Date(nu.getTime() + betaaltermijn * 86400000),
	};
}

// het volgende nummer van dit jaar, bijv. 2026-0007. De cron draait één keer per dag, dus
// er schrijft nooit iets tegelijk aan de teller.
async function volgendNummer(env, jaar) {
	const teller = Number((await env.FACTUREN.get(`teller:${jaar}`)) ?? 0) + 1;
	await env.FACTUREN.put(`teller:${jaar}`, String(teller));
	return `${jaar}-${String(teller).padStart(4, "0")}`;
}

function base64(bytes) {
	let binair = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binair += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binair);
}

async function verstuur(env, mail, sleutel) {
	const res = await fetch("https://api.resend.com/emails", {
		method: "POST",
		headers: {
			Authorization: `Bearer ${env.RESEND_API_KEY}`,
			"Content-Type": "application/json",
			"Idempotency-Key": sleutel, // Resend verstuurt dezelfde sleutel maar één keer
		},
		body: JSON.stringify(mail),
	});
	if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
}

async function factureer(env, klant, maand, nu) {
	const klaar = `verstuurd:${klant.id}:${maand.sleutel}`;
	if (await env.FACTUREN.get(klaar)) return null;

	// een nummer dat al vergeven is maar waarvan het versturen mislukte, wordt hergebruikt
	const nummerSleutel = `nummer:${klant.id}:${maand.sleutel}`;
	let nummer = await env.FACTUREN.get(nummerSleutel);
	if (!nummer) {
		nummer = await volgendNummer(env, maand.jaar);
		await env.FACTUREN.put(nummerSleutel, nummer);
	}

	const factuur = stelOp(klant, nummer, nu, maand.periode, Number(env.BETAALTERMIJN));
	const pdf = await maakPdf(factuur, bedrijf);
	await verstuur(
		env,
		{
			from: `${bedrijf.naam} <${env.AFZENDER}>`,
			to: [klant.email],
			bcc: [env.KOPIE],
			reply_to: bedrijf.email,
			subject: `Factuur ${nummer} van ${bedrijf.naam} (${maand.periode})`,
			text: [
				`Beste ${klant.contactpersoon || klant.naam},`,
				"",
				`In de bijlage vind je factuur ${nummer} voor ${maand.periode}, totaal ${geld(factuur.totaal)}.`,
				`Graag betalen vóór ${datum(factuur.vervaldatum)} op ${bedrijf.iban} t.n.v. ${bedrijf.naam}, onder vermelding van het factuurnummer.`,
				"",
				"Vragen? Beantwoord deze mail.",
				"",
				"Groet,",
				bedrijf.naam,
			].join("\n"),
			attachments: [{ filename: `Factuur ${nummer}.pdf`, content: base64(pdf) }],
		},
		`factuur-${nummer}`,
	);
	await env.FACTUREN.put(klaar, JSON.stringify({ nummer, totaal: factuur.totaal, verstuurd: nu.toISOString() }));
	return nummer;
}

async function maandrun(env) {
	const nu = new Date();
	const maand = deMaand(nu);
	controleer();

	const fouten = [];
	for (const klant of klanten.filter((k) => k.actief)) {
		try {
			const nummer = await factureer(env, klant, maand, nu);
			if (nummer) console.log(`factuur ${nummer} verstuurd naar ${klant.id}`);
		} catch (fout) {
			console.error(`factuur voor ${klant.id} mislukt`, fout);
			fouten.push(`${klant.naam}: ${fout.message}`);
		}
	}

	if (fouten.length) {
		await fetch("https://api.resend.com/emails", {
			method: "POST",
			headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				from: `Facturen <${env.AFZENDER}>`,
				to: [env.KOPIE],
				subject: `Facturen ${maand.periode}: ${fouten.length} mislukt`,
				text: `Deze facturen zijn niet verstuurd, morgen wordt het opnieuw geprobeerd (t/m de 3e):\n\n${fouten.join("\n")}`,
			}),
		}).catch((fout) => console.error("foutmelding versturen mislukt", fout));
		throw new Error(`${fouten.length} facturen mislukt`);
	}
}

export default {
	async scheduled(_event, env, ctx) {
		ctx.waitUntil(maandrun(env));
	},

	// alleen lokaal (VOORBEELD=aan): /voorbeeld?klant=<id> toont de PDF zonder iets te versturen of op te slaan
	async fetch(request, env) {
		const url = new URL(request.url);
		if (env.VOORBEELD !== "aan" || url.pathname !== "/voorbeeld") return new Response("Niet gevonden", { status: 404 });
		const klant = klanten.find((k) => k.id === url.searchParams.get("klant")) ?? klanten[0];
		if (!klant) return new Response("Geen klanten in klanten.js", { status: 404 });
		const nu = new Date();
		const factuur = stelOp(klant, "VOORBEELD", nu, deMaand(nu).periode, Number(env.BETAALTERMIJN));
		return new Response(await maakPdf(factuur, bedrijf), { headers: { "Content-Type": "application/pdf" } });
	},
};
