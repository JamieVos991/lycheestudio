// API van de beheerpagina. Elke route controleert eerst de sessie (admin.js).
//   GET  /admin/overzicht        alles voor de pagina: agenda, facturen, klanten, kosten
//   POST /admin/klant            klant toevoegen of wijzigen
//   POST /admin/klant/verwijder  klant verwijderen, alleen zonder facturen
//   POST /admin/factuur/betaald  factuur als (on)betaald markeren
//   POST /admin/kosten           vaste kosten toevoegen of wijzigen
//   POST /admin/kosten/verwijder vaste kosten verwijderen
import { Afwijzing } from "./afwijzing.js";
import { sessie } from "./admin.js";
import { klantUitRij, ontbrekend } from "./facturen.js";
import { vandaag, plusDagen, opDag } from "./tijd.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VENSTER = 60; // dagen vooruit in de agenda

const tekst = (waarde, max, melding) => {
	const t = String(waarde ?? "").trim();
	if (t.length > max) throw new Afwijzing(422, melding);
	return t;
};
const bedragInCenten = (waarde, melding) => {
	const getal = Number(String(waarde).replace(",", "."));
	if (!Number.isFinite(getal) || getal < 0 || getal > 1_000_000) throw new Afwijzing(422, melding);
	return Math.round(getal * 100);
};

// dollarkoers van de ECB, een dag bewaard in de cache van Cloudflare
async function dollarKoers() {
	try {
		const res = await fetch("https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR", { cf: { cacheTtl: 86400 } });
		const { rates } = await res.json();
		return rates?.EUR ?? null;
	} catch {
		return null;
	}
}

// btw per kwartaal en de inkomstenbelasting, voor dit jaar en het volgende
function belastingDeadlines(jaar) {
	return [jaar, jaar + 1].flatMap((j) => [
		{ datum: `${j}-01-31`, titel: `Btw-aangifte Q4 ${j - 1}` },
		{ datum: `${j}-04-30`, titel: `Btw-aangifte Q1 ${j}` },
		{ datum: `${j}-05-01`, titel: `Aangifte inkomstenbelasting ${j - 1}` },
		{ datum: `${j}-07-31`, titel: `Btw-aangifte Q2 ${j}` },
		{ datum: `${j}-10-31`, titel: `Btw-aangifte Q3 ${j}` },
	]);
}

// de afschrijfdatums van één post binnen het venster
function afschrijvingen(kost, van, tot) {
	const [jaar, maand] = van.split("-").map(Number);
	const datums = [];
	for (let i = 0; i < 14; i++) {
		const m = ((maand - 1 + i) % 12) + 1;
		const j = jaar + Math.floor((maand - 1 + i) / 12);
		if (kost.periode === "jaar" && m !== kost.maand) continue;
		datums.push(opDag(j, m, kost.dag));
	}
	return datums.filter((d) => d >= van && d <= tot);
}

async function overzicht(request, env) {
	await sessie(request, env);
	const [klanten, facturen, kosten, koers] = await Promise.all([
		env.DB.prepare("SELECT * FROM klanten ORDER BY naam").all(),
		env.DB.prepare("SELECT * FROM facturen WHERE verstuurd_op IS NOT NULL ORDER BY nummer DESC").all(),
		env.DB.prepare("SELECT * FROM kosten ORDER BY naam").all(),
		dollarKoers(),
	]);

	const nu = vandaag();
	const tot = plusDagen(nu, VENSTER);
	const inEuro = (k) => (k.valuta === "USD" ? (koers ? Math.round(k.bedrag * koers) : null) : k.bedrag);

	const agenda = [
		// openstaande facturen, te late altijd, ook buiten het venster
		...facturen.results
			.filter((f) => !f.betaald_op && f.vervaldatum <= tot)
			.map((f) => ({ datum: f.vervaldatum, soort: "klant", titel: `${f.klant_naam} betaalt ${f.nummer}`, bedrag: f.totaal, teLaat: f.vervaldatum < nu })),
		...belastingDeadlines(Number(nu.slice(0, 4)))
			.filter((b) => b.datum >= nu && b.datum <= tot)
			.map((b) => ({ ...b, soort: "belasting" })),
		...kosten.results
			.filter((k) => k.actief === 1)
			.flatMap((k) => afschrijvingen(k, nu, tot).map((datum) => ({ datum, soort: "kosten", titel: k.naam, bedrag: k.bedrag, valuta: k.valuta }))),
	].sort((a, b) => a.datum.localeCompare(b.datum));

	const perMaand = kosten.results
		.filter((k) => k.actief === 1)
		.map((k) => {
			const euro = inEuro(k);
			return euro === null || k.periode === "maand" ? euro : euro / 12;
		});

	return {
		vandaag: nu,
		ontbrekend: ontbrekend(env),
		agenda,
		facturen: facturen.results,
		klanten: klanten.results.map(klantUitRij),
		kosten: kosten.results.map((k) => ({ ...k, actief: k.actief === 1 })),
		kostenPerMaand: perMaand.includes(null) ? null : Math.round(perMaand.reduce((a, b) => a + b, 0)),
		koers,
	};
}

async function bewaarKlant(request, env) {
	await sessie(request, env);
	const invoer = await request.json().catch(() => ({}));
	const naam = tekst(invoer.naam, 120, "Naam is te lang");
	const email = tekst(invoer.email, 200, "E-mailadres is te lang");
	if (naam === "") throw new Afwijzing(422, "Vul de naam van de klant in");
	if (!EMAIL.test(email)) throw new Afwijzing(422, "Vul een geldig e-mailadres in");
	const btw = Number(invoer.btw);
	if (![0, 9, 21].includes(btw)) throw new Afwijzing(422, "Kies 0, 9 of 21 procent btw");
	const regels = (Array.isArray(invoer.regels) ? invoer.regels : []).map((r) => ({
		omschrijving: tekst(r.omschrijving, 120, "Een omschrijving is te lang"),
		bedrag: bedragInCenten(r.bedrag, `Ongeldig bedrag bij "${r.omschrijving}"`) / 100,
	}));
	if (!regels.length || regels.some((r) => r.omschrijving === "")) throw new Afwijzing(422, "Geef minstens één factuurregel met omschrijving en bedrag");

	const id = typeof invoer.id === "string" && invoer.id ? invoer.id : crypto.randomUUID();
	await env.DB.prepare(
		`INSERT INTO klanten (id, naam, contactpersoon, email, adres, btw, regels, actief) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
		 ON CONFLICT (id) DO UPDATE SET naam = ?2, contactpersoon = ?3, email = ?4, adres = ?5, btw = ?6, regels = ?7, actief = ?8`,
	)
		.bind(
			id,
			naam,
			tekst(invoer.contactpersoon, 120, "Contactpersoon is te lang"),
			email,
			tekst(invoer.adres, 300, "Adres is te lang"),
			btw,
			JSON.stringify(regels),
			invoer.actief === false ? 0 : 1,
		)
		.run();
	return { id };
}

async function verwijderKlant(request, env) {
	await sessie(request, env);
	const { id } = await request.json().catch(() => ({}));
	const heeftFacturen = await env.DB.prepare("SELECT 1 FROM facturen WHERE klant_id = ?1 LIMIT 1").bind(String(id)).first();
	if (heeftFacturen) throw new Afwijzing(409, "Deze klant heeft facturen; zet de klant op pauze in plaats van verwijderen");
	await env.DB.prepare("DELETE FROM klanten WHERE id = ?1").bind(String(id)).run();
}

async function markeerBetaald(request, env) {
	await sessie(request, env);
	const { nummer, betaald } = await request.json().catch(() => ({}));
	const { meta } = await env.DB.prepare("UPDATE facturen SET betaald_op = ?1 WHERE nummer = ?2")
		.bind(betaald ? vandaag() : null, String(nummer))
		.run();
	if (!meta.changes) throw new Afwijzing(404, "Factuur niet gevonden");
}

async function bewaarKosten(request, env) {
	await sessie(request, env);
	const invoer = await request.json().catch(() => ({}));
	const naam = tekst(invoer.naam, 120, "Naam is te lang");
	if (naam === "") throw new Afwijzing(422, "Vul de naam van het product in");
	const valuta = invoer.valuta === "USD" ? "USD" : "EUR";
	const periode = invoer.periode === "jaar" ? "jaar" : "maand";
	const dag = Number(invoer.dag);
	const maand = periode === "jaar" ? Number(invoer.maand) : null;
	if (!Number.isInteger(dag) || dag < 1 || dag > 31) throw new Afwijzing(422, "Kies een dag van 1 tot en met 31");
	if (periode === "jaar" && (!Number.isInteger(maand) || maand < 1 || maand > 12)) throw new Afwijzing(422, "Kies de maand van afschrijven");
	const waarden = [naam, bedragInCenten(invoer.bedrag, "Vul een geldig bedrag in"), valuta, periode, dag, maand, invoer.actief === false ? 0 : 1];

	if (invoer.id) {
		await env.DB.prepare("UPDATE kosten SET naam = ?1, bedrag = ?2, valuta = ?3, periode = ?4, dag = ?5, maand = ?6, actief = ?7 WHERE id = ?8")
			.bind(...waarden, Number(invoer.id))
			.run();
	} else {
		await env.DB.prepare("INSERT INTO kosten (naam, bedrag, valuta, periode, dag, maand, actief) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
			.bind(...waarden)
			.run();
	}
}

async function verwijderKosten(request, env) {
	await sessie(request, env);
	const { id } = await request.json().catch(() => ({}));
	await env.DB.prepare("DELETE FROM kosten WHERE id = ?1").bind(Number(id)).run();
}

export const BEHEER_ROUTES = {
	"GET /admin/overzicht": overzicht,
	"POST /admin/klant": bewaarKlant,
	"POST /admin/klant/verwijder": verwijderKlant,
	"POST /admin/factuur/betaald": markeerBetaald,
	"POST /admin/kosten": bewaarKosten,
	"POST /admin/kosten/verwijder": verwijderKosten,
};
