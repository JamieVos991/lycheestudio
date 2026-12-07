// API van de beheerpagina. Elke route controleert eerst de sessie (admin.js).
//   GET  /admin/overzicht        alles voor de pagina: agenda, facturen, klanten, kosten
//   POST /admin/klant            klant toevoegen of wijzigen
//   POST /admin/klant/verwijder  klant verwijderen, alleen zonder facturen
//   POST /admin/factuur/betaald  factuur als (on)betaald markeren
//   POST /admin/factuur/nu       de factuur van deze maand meteen versturen
//   POST /admin/factuur/verwijder  factuur weghalen
//   POST /admin/factuur/overslaan  een geplande maandfactuur één maand overslaan
//   POST /admin/factuur/los      een losse factuur (bijv. oplevering) maken en meteen versturen
//   GET  /admin/factuur/pdf?nummer=  de PDF zoals de klant hem kreeg
//   POST /admin/factuur/opnieuw  een verstuurde factuur nog een keer mailen
//   POST /admin/factuur/crediteer  een creditfactuur maken voor een verstuurde factuur, en mailen
//   GET  /admin/export?jaar=     alle facturen van een jaar: CSV en PDF's in één zip
//   POST /admin/kosten           vaste kosten toevoegen of wijzigen
//   POST /admin/kosten/verwijder vaste kosten verwijderen
import { Afwijzing } from "./afwijzing.js";
import { sessie } from "./admin.js";
import { klantUitRij, ontbrekend, factuurdagIn, factureer, verstuurLos, verstuurOpnieuw, crediteer } from "./facturen.js";
import { maakZip } from "./zip.js";
import { volgendeHerinnering } from "./herinneringen.js";
import { vandaag, plusDagen, opDag } from "./tijd.js";
import { archiveerBetaallink } from "./mollie.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATUM = /^\d{4}-\d{2}-\d{2}$/;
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

// nog te betalen: niet betaald, geen creditfactuur en niet gecrediteerd
const openstaand = (f) => !f.betaald_op && f.soort !== "credit" && !f.gecrediteerd_door;

// alle kolommen van een factuur behalve de PDF
const KOLOMMEN =
	"nummer, klant_id, klant_naam, soort, maand, omschrijving, totaal, subtotaal, btw, btw_bedrag, datum, vervaldatum, betaallink, verstuurd_op, betaald_op, betaald_via, herinnering1_op, herinnering2_op, credit_voor, gecrediteerd_door";

// omzet en btw per kwartaal (op factuurdatum), per tarief, voor de aangifte
function btwPerKwartaal(facturen) {
	const kwartalen = new Map();
	for (const f of facturen) {
		const jaar = Number(f.datum.slice(0, 4));
		const kwartaal = Math.ceil(Number(f.datum.slice(5, 7)) / 3);
		const sleutel = `${jaar}-Q${kwartaal}`;
		if (!kwartalen.has(sleutel)) {
			// de aangifte moet binnen zijn op de laatste dag van de maand na het kwartaal
			const deadline = kwartaal === 4 ? `${jaar + 1}-01-31` : `${jaar}-${["04-30", "07-31", "10-31"][kwartaal - 1]}`;
			kwartalen.set(sleutel, { jaar, kwartaal, deadline, aantal: 0, omzet: 0, btw: 0, tarieven: {} });
		}
		const k = kwartalen.get(sleutel);
		const t = (k.tarieven[f.btw] ??= { omzet: 0, btw: 0 });
		k.aantal++;
		k.omzet += f.subtotaal;
		k.btw += f.btw_bedrag;
		t.omzet += f.subtotaal;
		t.btw += f.btw_bedrag;
	}
	return [...kwartalen.values()].sort((a, b) => b.jaar - a.jaar || b.kwartaal - a.kwartaal);
}

// Dit jaar per maand: omzet (excl. btw, op factuurdatum), vaste kosten en wat je overhoudt,
// plus wat je opzij moet zetten: de btw die nog afgedragen moet worden en een schatting van
// de inkomstenbelasting (IB_PERCENTAGE van de winst tot nu toe).
function jaarOverzicht(facturen, kosten, inEuro, nu, btw, ibPercentage) {
	const jaar = Number(nu.slice(0, 4));
	const maanden = Array.from({ length: 12 }, (_, i) => ({ maand: `${jaar}-${String(i + 1).padStart(2, "0")}`, omzet: 0, kosten: 0, voorbij: false }));
	for (const m of maanden) m.voorbij = m.maand <= nu.slice(0, 7);

	for (const f of facturen) {
		if (Number(f.datum.slice(0, 4)) === jaar) maanden[Number(f.datum.slice(5, 7)) - 1].omzet += f.subtotaal ?? 0;
	}
	// vaste kosten tot en met vandaag; een post zonder koers (dollars) telt niet mee
	let koersOntbreekt = false;
	for (const k of kosten.filter((k) => k.actief === 1)) {
		const euro = inEuro(k);
		const datums = afschrijvingen(k, `${jaar}-01-01`, nu);
		if (euro === null) {
			koersOntbreekt ||= datums.length > 0;
			continue;
		}
		for (const d of datums) maanden[Number(d.slice(5, 7)) - 1].kosten += euro;
	}
	for (const m of maanden) m.winst = m.omzet - m.kosten;

	const omzet = maanden.reduce((s, m) => s + m.omzet, 0);
	const kostenTotaal = maanden.reduce((s, m) => s + m.kosten, 0);
	const winst = omzet - kostenTotaal;
	// btw van kwartalen waarvan de aangifte nog moet komen
	const btwOpen = btw.filter((k) => k.deadline >= nu).reduce((s, k) => s + k.btw, 0);
	const ib = Math.max(0, Math.round((winst * ibPercentage) / 100));
	return { jaar, maanden, omzet, kosten: kostenTotaal, winst, btwOpen, ib, ibPercentage, opzij: btwOpen + ib, koersOntbreekt };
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
	// een kost met een startdatum telt pas vanaf die datum mee
	return datums.filter((d) => d >= van && d <= tot && (!kost.vanaf || d >= kost.vanaf));
}

// de eerstvolgende factuurdatum van een klant die nog niet verstuurd is
function volgendeFactuur(klant, nu, verstuurd) {
	// de cron draait om 08:00 UTC; is dat vandaag al geweest, dan is de eerstvolgende run morgen
	const run = new Date().getUTCHours() < 8 ? nu : plusDagen(nu, 1);
	const start = klant.vanaf > nu ? klant.vanaf : nu;
	const [jaar, maand] = start.split("-").map(Number);
	for (let i = 0; i < 14; i++) {
		const m = ((maand - 1 + i) % 12) + 1;
		const j = jaar + Math.floor((maand - 1 + i) / 12);
		const datum = factuurdagIn(klant, `${j}-${String(m).padStart(2, "0")}-01`);
		if (datum < klant.vanaf || verstuurd.has(`${klant.id}|${datum.slice(0, 7)}`)) continue;
		return datum < run ? run : datum; // al aan de beurt maar nog niet verstuurd: de volgende run
	}
	return null;
}

const totaalVan = (klant) => {
	const ex = klant.regels.reduce((som, r) => som + Math.round(r.bedrag * 100), 0);
	return ex + Math.round((ex * klant.btw) / 100);
};

async function overzicht(request, env) {
	await sessie(request, env);
	const [klanten, facturen, overgeslagen, kosten, koers] = await Promise.all([
		env.DB.prepare("SELECT * FROM klanten ORDER BY naam").all(),
		// zonder de PDF zelf, wel of hij er is
		env.DB.prepare(`SELECT ${KOLOMMEN}, pdf IS NOT NULL AS heeft_pdf FROM facturen WHERE verstuurd_op IS NOT NULL ORDER BY nummer DESC`).all(),
		env.DB.prepare("SELECT klant_id, maand FROM overslaan").all(),
		env.DB.prepare("SELECT * FROM kosten ORDER BY naam").all(),
		dollarKoers(),
	]);

	const nu = vandaag();
	const tot = plusDagen(nu, VENSTER);
	// de cron draait om 08:00 UTC; is dat vandaag al geweest, dan is de eerstvolgende run morgen
	const run = new Date().getUTCHours() < 8 ? nu : plusDagen(nu, 1);
	// verstuurde en overgeslagen maanden krijgen geen (nieuwe) automatische factuur
	const verstuurd = new Set([...facturen.results, ...overgeslagen.results].map((f) => `${f.klant_id}|${f.maand}`));
	const klantenLijst = klanten.results.map(klantUitRij).map((k) => ({
		...k,
		totaal: totaalVan(k),
		volgende: k.actief ? volgendeFactuur(k, nu, verstuurd) : null,
	}));
	const inEuro = (k) => (k.valuta === "USD" ? (koers ? Math.round(k.bedrag * koers) : null) : k.bedrag);

	const agenda = [
		// openstaande facturen, te late altijd, ook buiten het venster
		...facturen.results
			.filter((f) => openstaand(f) && f.vervaldatum <= tot)
			.map((f) => ({ datum: f.vervaldatum, soort: "klant", titel: `${f.klant_naam} betaalt ${f.nummer}`, nummer: f.nummer, bedrag: f.totaal, teLaat: f.vervaldatum < nu })),
		...klantenLijst
			.filter((k) => k.volgende && k.volgende <= tot)
			.map((k) => ({ datum: k.volgende, soort: "factuur", titel: `Factuur naar ${k.naam}`, klant_id: k.id, maand: k.volgende.slice(0, 7), bedrag: k.totaal })),
		...belastingDeadlines(Number(nu.slice(0, 4)))
			.filter((b) => b.datum >= nu && b.datum <= tot)
			.map((b) => ({ ...b, soort: "belasting" })),
		...kosten.results
			.filter((k) => k.actief === 1)
			.flatMap((k) => afschrijvingen(k, nu, tot).map((datum) => ({ datum, soort: "kosten", titel: k.naam, bedrag: k.bedrag, valuta: k.valuta }))),
		// geplande betalingsherinneringen; een die al aan de beurt is, gaat bij de volgende run
		...(env.HERINNERINGEN === "uit" ? [] : facturen.results)
			.map((f) => ({ f, volgende: volgendeHerinnering(f) }))
			.filter(({ volgende }) => volgende && volgende.datum <= tot)
			.map(({ f, volgende }) => ({
				datum: volgende.datum < run ? run : volgende.datum,
				soort: "herinnering",
				titel: `${volgende.stap === 1 ? "Herinnering" : "Tweede herinnering"} naar ${f.klant_naam} voor ${f.nummer}`,
				bedrag: f.totaal,
			})),
	].sort((a, b) => a.datum.localeCompare(b.datum));

	const perMaand = kosten.results
		.filter((k) => k.actief === 1)
		.map((k) => {
			const euro = inEuro(k);
			return euro === null || k.periode === "maand" ? euro : euro / 12;
		});

	const btw = btwPerKwartaal(facturen.results);

	return {
		vandaag: nu,
		ontbrekend: ontbrekend(env),
		agenda,
		facturen: facturen.results.map((f) => ({ ...f, heeft_pdf: f.heeft_pdf === 1 })),
		btw,
		jaar: jaarOverzicht(facturen.results, kosten.results, inEuro, nu, btw, Number(env.IB_PERCENTAGE ?? 30)),
		klanten: klantenLijst,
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

	const vanaf = String(invoer.vanaf ?? "");
	if (!DATUM.test(vanaf) || Number.isNaN(Date.parse(vanaf))) throw new Afwijzing(422, "Kies de datum van de eerste factuur");
	const id = typeof invoer.id === "string" && invoer.id ? invoer.id : crypto.randomUUID();
	await env.DB.prepare(
		`INSERT INTO klanten (id, naam, contactpersoon, email, straat, postcode, plaats, vanaf, btw, regels, actief)
		 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
		 ON CONFLICT (id) DO UPDATE SET naam = ?2, contactpersoon = ?3, email = ?4, straat = ?5, postcode = ?6, plaats = ?7,
		 vanaf = ?8, btw = ?9, regels = ?10, actief = ?11`,
	)
		.bind(
			id,
			naam,
			tekst(invoer.contactpersoon, 120, "Contactpersoon is te lang"),
			email,
			tekst(invoer.straat, 120, "Straat is te lang"),
			// Nederlandse postcode altijd als 1742 HC
			tekst(invoer.postcode, 12, "Postcode is te lang")
				.toUpperCase()
				.replace(/^(\d{4})\s*([A-Z]{2})$/, "$1 $2"),
			tekst(invoer.plaats, 80, "Plaats is te lang"),
			vanaf,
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
	await env.DB.batch([
		env.DB.prepare("DELETE FROM klanten WHERE id = ?1").bind(String(id)),
		env.DB.prepare("DELETE FROM overslaan WHERE klant_id = ?1").bind(String(id)),
	]);
}

async function markeerBetaald(request, env) {
	await sessie(request, env);
	const { nummer, betaald } = await request.json().catch(() => ({}));
	const { meta } = await env.DB.prepare("UPDATE facturen SET betaald_op = ?1, betaald_via = NULL WHERE nummer = ?2")
		.bind(betaald ? vandaag() : null, String(nummer))
		.run();
	if (!meta.changes) throw new Afwijzing(404, "Factuur niet gevonden");
}

// factuur weghalen; was het de laatst uitgegeven van dat jaar, dan krijgt de volgende factuur
// dat nummer weer, zodat er geen gat in de reeks valt
async function verwijderFactuur(request, env) {
	await sessie(request, env);
	const nummer = String((await request.json().catch(() => ({}))).nummer ?? "");
	const [, jaar, volgnummer] = nummer.match(/^(\d{4})-(\d+)$/) ?? [];
	if (!jaar) throw new Afwijzing(404, "Factuur niet gevonden");
	const { mollie_id } = (await env.DB.prepare("SELECT mollie_id FROM facturen WHERE nummer = ?1").bind(nummer).first()) ?? {};
	const [weg, , teller] = await env.DB.batch([
		env.DB.prepare("DELETE FROM facturen WHERE nummer = ?1").bind(nummer),
		// een weggehaalde creditfactuur: de oude factuur staat weer open
		env.DB.prepare("UPDATE facturen SET gecrediteerd_door = NULL WHERE gecrediteerd_door = ?1").bind(nummer),
		env.DB.prepare("UPDATE teller SET laatste = laatste - 1 WHERE jaar = ?1 AND laatste = ?2 AND NOT EXISTS (SELECT 1 FROM facturen WHERE nummer = ?3)")
			.bind(jaar, Number(volgnummer), nummer),
	]);
	if (!weg.meta.changes) throw new Afwijzing(404, "Factuur niet gevonden");
	await archiveerBetaallink(env, mollie_id);
	return { nummerVrij: teller.meta.changes > 0 };
}

// de factuur van deze maand meteen versturen, zonder op de geplande dag te wachten
async function verstuurNu(request, env) {
	await sessie(request, env);
	const { id } = await request.json().catch(() => ({}));
	const missend = ontbrekend(env);
	if (missend.length) throw new Afwijzing(409, `Vul eerst de bedrijfsgegevens in: ${missend.join(", ")}`);
	const rij = await env.DB.prepare("SELECT * FROM klanten WHERE id = ?1").bind(String(id)).first();
	if (!rij) throw new Afwijzing(404, "Klant niet gevonden");
	let nummer;
	try {
		nummer = await factureer(env, klantUitRij(rij), vandaag());
	} catch (fout) {
		console.error("nu versturen mislukt", fout);
		throw new Afwijzing(502, "Versturen mislukt, probeer het later opnieuw");
	}
	if (!nummer) throw new Afwijzing(409, "De factuur van deze maand is al verstuurd");
	return { nummer };
}

const pdfAntwoord = (inhoud, naam, soort) =>
	new Response(inhoud, {
		headers: {
			"Content-Type": soort,
			"Content-Disposition": `attachment; filename="${naam}"`,
			"Cache-Control": "no-store",
		},
	});

async function factuurPdf(request, env) {
	await sessie(request, env);
	const nummer = new URL(request.url).searchParams.get("nummer") ?? "";
	const rij = await env.DB.prepare("SELECT pdf FROM facturen WHERE nummer = ?1 AND verstuurd_op IS NOT NULL").bind(nummer).first();
	if (!rij) throw new Afwijzing(404, "Factuur niet gevonden");
	if (!rij.pdf) throw new Afwijzing(404, "Van deze factuur is geen PDF bewaard");
	return pdfAntwoord(new Uint8Array(rij.pdf), `Factuur ${nummer}.pdf`, "application/pdf");
}

async function crediteren(request, env) {
	await sessie(request, env);
	const nummer = String((await request.json().catch(() => ({}))).nummer ?? "");
	const missend = ontbrekend(env);
	if (missend.length) throw new Afwijzing(409, `Vul eerst de bedrijfsgegevens in: ${missend.join(", ")}`);
	let uitslag;
	try {
		uitslag = await crediteer(env, nummer, vandaag());
	} catch (fout) {
		console.error("crediteren mislukt", fout);
		throw new Afwijzing(502, "Versturen mislukt, probeer het later opnieuw");
	}
	if (uitslag.fout === "onbekend") throw new Afwijzing(404, "Factuur niet gevonden");
	if (uitslag.fout === "is-credit") throw new Afwijzing(409, "Een creditfactuur kun je niet crediteren");
	if (uitslag.fout === "al-gecrediteerd") throw new Afwijzing(409, "Deze factuur is al gecrediteerd");
	return { nummer: uitslag.nummer };
}

async function opnieuwVersturen(request, env) {
	await sessie(request, env);
	const nummer = String((await request.json().catch(() => ({}))).nummer ?? "");
	let uitslag;
	try {
		uitslag = await verstuurOpnieuw(env, nummer);
	} catch (fout) {
		console.error("opnieuw versturen mislukt", fout);
		throw new Afwijzing(502, "Versturen mislukt, probeer het later opnieuw");
	}
	if (uitslag === "onbekend") throw new Afwijzing(404, "Factuur niet gevonden");
	if (uitslag === "geen-pdf") throw new Afwijzing(409, "Van deze factuur is geen PDF bewaard, die kan niet opnieuw");
}

// bedragen voor de boekhouder: decimale komma, geen euroteken
const centen = (c) => (c == null ? "" : (c / 100).toFixed(2).replace(".", ","));
const cel = (waarde) => {
	const t = String(waarde ?? "");
	return /[";\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

async function exporteer(request, env) {
	await sessie(request, env);
	const jaar = new URL(request.url).searchParams.get("jaar") ?? "";
	if (!/^\d{4}$/.test(jaar)) throw new Afwijzing(422, "Kies een jaar");
	const { results } = await env.DB.prepare(
		`SELECT ${KOLOMMEN}, pdf FROM facturen WHERE verstuurd_op IS NOT NULL AND datum LIKE ?1 || '-%' ORDER BY nummer`,
	)
		.bind(jaar)
		.all();
	if (!results.length) throw new Afwijzing(404, `Geen facturen in ${jaar}`);

	const kop = ["Factuurnummer", "Factuurdatum", "Vervaldatum", "Klant", "Omschrijving", "Bedrag excl. btw", "Btw %", "Btw", "Totaal", "Betaald op", "Betaald via", "Bestand"];
	const regels = results.map((f) =>
		[
			f.nummer,
			f.datum,
			f.vervaldatum,
			f.klant_naam,
			f.soort === "maand" ? `Maandfactuur ${f.maand}` : f.omschrijving,
			centen(f.subtotaal),
			f.btw,
			centen(f.btw_bedrag),
			centen(f.totaal),
			f.betaald_op ?? "",
			f.betaald_op ? (f.betaald_via === "mollie" ? "Mollie" : "Bank") : "",
			f.pdf ? `Factuur ${f.nummer}.pdf` : "geen PDF bewaard",
		]
			.map(cel)
			.join(";"),
	);
	// met BOM, zodat Excel de euro's en accenten goed leest
	const csv = new TextEncoder().encode(`\ufeff${[kop.join(";"), ...regels].join("\r\n")}\r\n`);
	const zip = maakZip([
		{ naam: `facturen-${jaar}.csv`, inhoud: csv },
		...results.filter((f) => f.pdf).map((f) => ({ naam: `Factuur ${f.nummer}.pdf`, inhoud: new Uint8Array(f.pdf) })),
	]);
	return pdfAntwoord(zip, `Facturen ${jaar}.zip`, "application/zip");
}

// één geplande maandfactuur overslaan; de maanden daarna gaan gewoon door
async function slaOver(request, env) {
	await sessie(request, env);
	const invoer = await request.json().catch(() => ({}));
	const maand = String(invoer.maand ?? "");
	if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(maand)) throw new Afwijzing(422, "Ongeldige maand");
	const klant = await env.DB.prepare("SELECT 1 FROM klanten WHERE id = ?1").bind(String(invoer.klant_id ?? "")).first();
	if (!klant) throw new Afwijzing(404, "Klant niet gevonden");
	await env.DB.prepare("INSERT OR IGNORE INTO overslaan (klant_id, maand) VALUES (?1, ?2)").bind(String(invoer.klant_id), maand).run();
}

// een losse factuur, bijvoorbeeld de oplevering van een website, met aantallen en eventueel korting
async function losseFactuur(request, env) {
	await sessie(request, env);
	const invoer = await request.json().catch(() => ({}));
	const missend = ontbrekend(env);
	if (missend.length) throw new Afwijzing(409, `Vul eerst de bedrijfsgegevens in: ${missend.join(", ")}`);
	const rij = await env.DB.prepare("SELECT * FROM klanten WHERE id = ?1").bind(String(invoer.klant_id ?? "")).first();
	if (!rij) throw new Afwijzing(404, "Kies een klant");

	const lijst = Array.isArray(invoer.regels) ? invoer.regels.slice(0, 30) : [];
	const regels = lijst.map((r) => {
		const omschrijving = tekst(r.omschrijving, 160, "Omschrijving is te lang");
		const aantal = Number(String(r.aantal ?? 1).replace(",", "."));
		if (!Number.isFinite(aantal) || aantal <= 0 || aantal > 10_000) throw new Afwijzing(422, `Ongeldig aantal bij "${omschrijving}"`);
		return {
			omschrijving,
			toelichting: tekst(r.toelichting, 240, "Toelichting is te lang"),
			aantal,
			eenheid: tekst(r.eenheid, 20, "Eenheid is te lang"),
			tarief: bedragInCenten(r.tarief, `Ongeldig tarief bij "${omschrijving}"`),
		};
	});
	if (!regels.length || regels.some((r) => r.omschrijving === "")) throw new Afwijzing(422, "Geef minstens één regel met een omschrijving");
	const korting = Number(String(invoer.korting || 0).replace(",", "."));
	if (!Number.isFinite(korting) || korting < 0 || korting > 100) throw new Afwijzing(422, "Kies een korting van 0 tot en met 100 procent");
	const btw = Number(invoer.btw);
	if (![0, 9, 21].includes(btw)) throw new Afwijzing(422, "Kies 0, 9 of 21 procent btw");
	const offerte = String(invoer.offerte ?? "");
	if (offerte && (!DATUM.test(offerte) || Number.isNaN(Date.parse(offerte)))) throw new Afwijzing(422, "Ongeldige offertedatum");

	try {
		const nummer = await verstuurLos(env, klantUitRij(rij), {
			regels,
			korting,
			kortingTekst: tekst(invoer.kortingTekst, 80, "Tekst bij de korting is te lang"),
			btw,
			offerte,
			opmerking: tekst(invoer.opmerking, 200, "Opmerking is te lang"),
		}, vandaag());
		return { nummer };
	} catch (fout) {
		console.error("losse factuur mislukt", fout);
		throw new Afwijzing(502, "Versturen mislukt, probeer het later opnieuw");
	}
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
	const vanaf = String(invoer.vanaf ?? "") || null;
	if (vanaf && (!DATUM.test(vanaf) || Number.isNaN(Date.parse(vanaf)))) throw new Afwijzing(422, "Ongeldige datum van de eerste afschrijving");
	const waarden = [naam, bedragInCenten(invoer.bedrag, "Vul een geldig bedrag in"), valuta, periode, dag, maand, invoer.actief === false ? 0 : 1, vanaf];

	if (invoer.id) {
		await env.DB.prepare("UPDATE kosten SET naam = ?1, bedrag = ?2, valuta = ?3, periode = ?4, dag = ?5, maand = ?6, actief = ?7, vanaf = ?8 WHERE id = ?9")
			.bind(...waarden, Number(invoer.id))
			.run();
	} else {
		await env.DB.prepare("INSERT INTO kosten (naam, bedrag, valuta, periode, dag, maand, actief, vanaf) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")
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
	"POST /admin/factuur/nu": verstuurNu,
	"POST /admin/factuur/verwijder": verwijderFactuur,
	"POST /admin/factuur/los": losseFactuur,
	"POST /admin/factuur/overslaan": slaOver,
	"GET /admin/factuur/pdf": factuurPdf,
	"POST /admin/factuur/opnieuw": opnieuwVersturen,
	"POST /admin/factuur/crediteer": crediteren,
	"GET /admin/export": exporteer,
	"POST /admin/kosten": bewaarKosten,
	"POST /admin/kosten/verwijder": verwijderKosten,
};
