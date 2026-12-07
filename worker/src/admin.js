// Inloggen voor de beheerpagina (lychees.studio/admin.html).
//   POST /login         { gebruiker, wachtwoord }  →  { stap: "code", id }, en een code per mail
//   POST /login/code    { id, code }  →  { token }
//   GET  /admin/sessie  Authorization: Bearer <token>  →  { gebruiker }
// Er is één beheerder: ADMIN_GEBRUIKER (var) met ADMIN_WACHTWOORD (geheim). Het token is
// ondertekend met SESSIE_SLEUTEL (geheim) en verloopt na 8 uur.
// Na het wachtwoord komt een tweede stap: een code van 6 cijfers per mail naar ONTVANGER, 10 minuten
// geldig en 5 pogingen. Alleen wie het wachtwoord én de mailbox heeft, komt erin.
import { Afwijzing } from "./afwijzing.js";
import { stuurMail } from "./facturen.js";

const GELDIG = 8 * 60 * 60; // seconden
const CODE_GELDIG = 10 * 60; // seconden
const POGINGEN = 5;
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

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
// de code wordt niet zelf bewaard, alleen een HMAC ervan
const codeHash = async (env, id, code) => hex(await crypto.subtle.sign("HMAC", await sleutel(env), tekst.encode(`inlogcode:${id}:${code}`)));

async function remLogin(request, env) {
	const ip = request.headers.get("CF-Connecting-IP") ?? "onbekend";
	if (!(await env.LIMIET_LOGIN.limit({ key: ip })).success) {
		throw new Afwijzing(429, "Te veel pogingen, probeer het over een minuut opnieuw");
	}
}

async function maakToken(env, gebruiker) {
	const inhoud = naarB64(tekst.encode(JSON.stringify({ sub: gebruiker, exp: Math.floor(Date.now() / 1000) + GELDIG })));
	const handtekening = await crypto.subtle.sign("HMAC", await sleutel(env), tekst.encode(inhoud));
	return `${inhoud}.${naarB64(new Uint8Array(handtekening))}`;
}

export async function inloggen(request, env) {
	controleerInstelling(env);
	await remLogin(request, env);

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

	// wachtwoord goed: een code per mail als tweede stap
	const id = crypto.randomUUID();
	const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
	const nu = Math.floor(Date.now() / 1000);
	await env.DB.batch([
		env.DB.prepare("DELETE FROM inlogcodes WHERE verloopt < ?1").bind(nu),
		env.DB.prepare("INSERT INTO inlogcodes (id, code_hash, verloopt) VALUES (?1, ?2, ?3)").bind(id, await codeHash(env, id, code), nu + CODE_GELDIG),
	]);
	try {
		await stuurMail(env, {
			from: `Lychees.studio beheer <${env.AFZENDER}>`,
			to: [env.ONTVANGER],
			subject: `Je inlogcode: ${code}`,
			text: `Je inlogcode voor de beheerpagina is ${code}

De code is 10 minuten geldig. Heb jij niet net ingelogd? Dan kent iemand je wachtwoord: verander het meteen.`,
		});
	} catch (fout) {
		console.error("inlogcode versturen mislukt", fout);
		throw new Afwijzing(502, "De inlogcode kon niet gemaild worden, probeer het opnieuw");
	}
	return { stap: "code", id };
}

export async function inlogcode(request, env) {
	controleerInstelling(env);
	await remLogin(request, env);
	const invoer = await request.json().catch(() => ({}));
	const id = String(invoer.id ?? "");
	const code = String(invoer.code ?? "").replace(/\s/g, "");
	if (!/^\d{6}$/.test(code)) throw new Afwijzing(422, "Vul de 6 cijfers uit de mail in");

	// telt de poging meteen, zodat raden ook bij gelijktijdige verzoeken na 5 keer stopt
	const rij = await env.DB.prepare(
		"UPDATE inlogcodes SET pogingen = pogingen + 1 WHERE id = ?1 AND pogingen < ?2 AND verloopt >= ?3 RETURNING code_hash",
	)
		.bind(id, POGINGEN, Math.floor(Date.now() / 1000))
		.first();
	if (!rij) throw new Afwijzing(401, "Deze code is verlopen, log opnieuw in");
	if (!(await gelijk(await codeHash(env, id, code), rij.code_hash))) throw new Afwijzing(401, "De code klopt niet");

	await env.DB.prepare("DELETE FROM inlogcodes WHERE id = ?1").bind(id).run();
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
