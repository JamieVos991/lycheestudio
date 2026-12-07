// Mail-API van lychees.studio, draait als Cloudflare Worker en verstuurt via Resend.
//   POST /contact       contactformulier, mail naar ONTVANGER
//   POST /login         inloggen voor de beheerpagina, daarna /login/code (zie admin.js)
//   GET  /admin/sessie  controleert of een beheerder ingelogd is
//   /admin/...          klanten, facturen en vaste kosten (zie beheer.js)
//   POST /mollie        Mollie meldt een betaling (zie mollie.js); komt niet van de eigen site
// Daarnaast verstuurt de cron (scheduled) elke maand de facturen (zie facturen.js) en
// herinneringen voor wat te laat is (zie herinneringen.js).
// Het formulier post dezelfde velden als naar Formspree (FormData), en fouten hebben
// dezelfde vorm ({ errors: [{ message }] }), dus main.js hoeft daarvoor niet te veranderen.
// De sleutels staan als geheim in Cloudflare (RESEND_API_KEY, TURNSTILE_SECRET,
// ADMIN_WACHTWOORD, SESSIE_SLEUTEL en eventueel MOLLIE_API_KEY), niet in de code.
import { Afwijzing } from "./afwijzing.js";
import { inloggen, inlogcode, sessie } from "./admin.js";
import { BEHEER_ROUTES } from "./beheer.js";
import { maandrun } from "./facturen.js";
import { mollieWebhook } from "./mollie.js";
import { stuurHerinneringen } from "./herinneringen.js";

const HERKOMST = ["https://lychees.studio", "https://www.lychees.studio"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function antwoord(status, melding, herkomst, gegevens = {}) {
	const inhoud = melding ? { errors: [{ message: melding }] } : { ok: true, ...gegevens };
	return new Response(JSON.stringify(inhoud), {
		status,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"X-Content-Type-Options": "nosniff",
			"Access-Control-Allow-Origin": herkomst,
			Vary: "Origin",
		},
	});
}

// enters horen niet in een onderwerp of naam
const eenRegel = (tekst) => String(tekst ?? "").replace(/[\r\n]+/g, " ").trim();

async function verstuur(env, mail) {
	const res = await fetch("https://api.resend.com/emails", {
		method: "POST",
		headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
		body: JSON.stringify(mail),
	});
	if (!res.ok) {
		console.error("Resend", res.status, await res.text());
		throw new Afwijzing(500, "Versturen mislukt");
	}
}

// Cloudflare Turnstile: bevestigt dat het formulier door een mens is verstuurd
async function controleerMens(token, ip, env) {
	if (typeof token !== "string" || token === "" || token.length > 2048) {
		throw new Afwijzing(403, "Controle mislukt, probeer het opnieuw");
	}
	const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip }),
	});
	const uitslag = await res.json().catch(() => ({}));
	if (uitslag.success !== true) {
		console.error("Turnstile", uitslag["error-codes"]);
		throw new Afwijzing(403, "Controle mislukt, probeer het opnieuw");
	}
}

async function contact(invoer, request, env) {
	// verborgen veld ingevuld: een bot. Doe alsof het gelukt is.
	if (String(invoer.get("_gotcha") ?? "").trim() !== "") return;

	const ip = request.headers.get("CF-Connecting-IP") ?? "onbekend";
	if (!(await env.LIMIET_CONTACT.limit({ key: ip })).success) {
		throw new Afwijzing(429, "Te veel berichten, probeer het later opnieuw");
	}
	await controleerMens(invoer.get("cf-turnstile-response"), ip, env);

	const naam = eenRegel(invoer.get("name"));
	const bedrijf = eenRegel(invoer.get("company"));
	const email = String(invoer.get("email") ?? "").trim();
	const bericht = String(invoer.get("message") ?? "").trim();
	if (naam === "" || naam.length > 120) throw new Afwijzing(422, "Vul je naam in");
	if (bedrijf.length > 120) throw new Afwijzing(422, "Bedrijfsnaam is te lang");
	if (!EMAIL.test(email) || email.length > 200) throw new Afwijzing(422, "Vul een geldig e-mailadres in");
	if (bericht === "" || bericht.length > 5000) throw new Afwijzing(422, "Vul een bericht in");

	await verstuur(env, {
		from: `Lychees.studio website <${env.AFZENDER}>`,
		to: [env.ONTVANGER],
		reply_to: email, // op Beantwoorden klikken gaat naar de bezoeker
		subject: `Nieuw bericht via lychees.studio van ${naam}`,
		text: `Naam: ${naam}\nBedrijf: ${bedrijf || "-"}\nE-mail: ${email}\n\n${bericht}\n\n--\nVerstuurd via het contactformulier op lychees.studio`,
	});
}

const ROUTES = {
	"POST /contact": async (request, env) => {
		let invoer;
		try {
			invoer = await request.formData();
		} catch {
			throw new Afwijzing(400, "Ongeldige invoer");
		}
		await contact(invoer, request, env);
	},
	"POST /login": inloggen,
	"POST /login/code": inlogcode,
	"GET /admin/sessie": sessie,
	...BEHEER_ROUTES,
};

export default {
	async fetch(request, env) {
		// Mollie belt zelf aan, zonder Origin; de webhook vertrouwt niets en vraagt alles na bij Mollie
		if (request.method === "POST" && new URL(request.url).pathname === "/mollie") {
			return mollieWebhook(request, env).catch((fout) => {
				console.error("webhook van Mollie mislukt", fout);
				return new Response("later opnieuw", { status: 500 });
			});
		}

		const herkomst = request.headers.get("Origin") ?? "";
		// alleen vanaf de eigen site; EXTRA_HERKOMST is voor lokaal testen (wrangler dev --var)
		const toegestaan = [...HERKOMST, ...(env.EXTRA_HERKOMST ? [env.EXTRA_HERKOMST] : [])];
		if (!toegestaan.includes(herkomst)) return antwoord(403, "Niet toegestaan", HERKOMST[0]);

		if (request.method === "OPTIONS") {
			return new Response(null, {
				status: 204,
				headers: {
					"Access-Control-Allow-Origin": herkomst,
					"Access-Control-Allow-Methods": "GET, POST",
					"Access-Control-Allow-Headers": "Authorization, Content-Type",
					"Access-Control-Max-Age": "86400",
					Vary: "Origin",
				},
			});
		}

		const route = ROUTES[`${request.method} ${new URL(request.url).pathname}`];
		if (!route) return antwoord(404, "Niet gevonden", herkomst);

		try {
			const uitkomst = await route(request, env);
			// een bestand (PDF, zip) gaat zoals het is, met de CORS-kop erbij
			if (uitkomst instanceof Response) {
				uitkomst.headers.set("Access-Control-Allow-Origin", herkomst);
				uitkomst.headers.set("Vary", "Origin");
				uitkomst.headers.set("X-Content-Type-Options", "nosniff");
				return uitkomst;
			}
			return antwoord(200, "", herkomst, uitkomst);
		} catch (fout) {
			if (fout instanceof Afwijzing) return antwoord(fout.status, fout.message, herkomst);
			console.error(fout);
			return antwoord(500, "Er ging iets mis, probeer het opnieuw", herkomst);
		}
	},

	// facturen van deze maand, zie [triggers] in wrangler.toml
	// en daarna de betalingsherinneringen (zie herinneringen.js), ook als er een factuur mislukte
	async scheduled(controller, env, ctx) {
		ctx.waitUntil(
			(async () => {
				try {
					await maandrun(env);
				} finally {
					await stuurHerinneringen(env);
				}
			})(),
		);
	},
};
