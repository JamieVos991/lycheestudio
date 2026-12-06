// Inloggen voor de beheerpagina (lychees.studio/admin.html).
//   POST /login         { gebruiker, wachtwoord }  →  { token }
//   GET  /admin/sessie  Authorization: Bearer <token>  →  { gebruiker }
// Er is één beheerder: ADMIN_GEBRUIKER (var) met ADMIN_WACHTWOORD (geheim). Het token is
// ondertekend met SESSIE_SLEUTEL (geheim) en verloopt na 8 uur; de Worker bewaart niets.
import { Afwijzing } from "./afwijzing.js";

const GELDIG = 8 * 60 * 60; // seconden
const tekst = new TextEncoder();

const naarB64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const vanB64 = (b64) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

function controleerInstelling(env) {
	if (!env.ADMIN_GEBRUIKER || !env.ADMIN_WACHTWOORD || (env.SESSIE_SLEUTEL ?? "").length < 32) {
		console.error("ADMIN_GEBRUIKER, ADMIN_WACHTWOORD of SESSIE_SLEUTEL ontbreekt");
		throw new Afwijzing(503, "Inloggen is nog niet ingesteld");
	}
}

const sleutel = (env) =>
	crypto.subtle.importKey("raw", tekst.encode(env.SESSIE_SLEUTEL), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

// vergelijkt in vaste tijd, zodat de responstijd niets over het wachtwoord verraadt
async function gelijk(a, b) {
	const [ha, hb] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", tekst.encode(s))));
	return crypto.subtle.timingSafeEqual(ha, hb);
}

async function maakToken(env, gebruiker) {
	const inhoud = naarB64(tekst.encode(JSON.stringify({ sub: gebruiker, exp: Math.floor(Date.now() / 1000) + GELDIG })));
	const handtekening = await crypto.subtle.sign("HMAC", await sleutel(env), tekst.encode(inhoud));
	return `${inhoud}.${naarB64(new Uint8Array(handtekening))}`;
}

export async function inloggen(request, env) {
	controleerInstelling(env);
	const ip = request.headers.get("CF-Connecting-IP") ?? "onbekend";
	if (!(await env.LIMIET_LOGIN.limit({ key: ip })).success) {
		throw new Afwijzing(429, "Te veel pogingen, probeer het over een minuut opnieuw");
	}

	const invoer = await request.json().catch(() => ({}));
	const gebruiker = String(invoer.gebruiker ?? "").trim().toLowerCase();
	const wachtwoord = String(invoer.wachtwoord ?? "");
	if (gebruiker === "" || wachtwoord === "" || gebruiker.length > 200 || wachtwoord.length > 200) {
		throw new Afwijzing(422, "Vul je gebruikersnaam en wachtwoord in");
	}

	// beide altijd vergelijken, zodat een bekende gebruikersnaam niet sneller faalt
	const [goedeGebruiker, goedWachtwoord] = await Promise.all([
		gelijk(gebruiker, env.ADMIN_GEBRUIKER.toLowerCase()),
		gelijk(wachtwoord, env.ADMIN_WACHTWOORD),
	]);
	if (!goedeGebruiker || !goedWachtwoord) throw new Afwijzing(401, "Gebruikersnaam of wachtwoord klopt niet");

	return { token: await maakToken(env, env.ADMIN_GEBRUIKER) };
}

export async function sessie(request, env) {
	controleerInstelling(env);
	const [inhoud, handtekening] = (request.headers.get("Authorization") ?? "").replace(/^Bearer /, "").split(".");
	try {
		const klopt = await crypto.subtle.verify("HMAC", await sleutel(env), vanB64(handtekening), tekst.encode(inhoud));
		const gegevens = JSON.parse(new TextDecoder().decode(vanB64(inhoud)));
		if (klopt && gegevens.exp > Date.now() / 1000) return { gebruiker: gegevens.sub };
	} catch {
		// kapot of leeg token: hieronder afgewezen
	}
	throw new Afwijzing(401, "Niet ingelogd");
}
