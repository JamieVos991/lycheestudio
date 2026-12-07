// Maakt de PDF van één factuur (A4) met pdf-lib, dat ook in een Worker draait.
// Dezelfde opmaak als de handgemaakte facturen van Lychees.studio: crème papier, rode zijbalk
// met het factuurnummer, rode labels, Inter Tight en een zwart vak voor het totaal.
import { PDFDocument, PDFName, PDFString, rgb, degrees, setCharacterSpacing } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";

const hex = (h) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const INKT = hex("#111111");
const ROOD = hex("#c9293f");
const PAPIER = hex("#f9e9e9");
const GRIJS = hex("#555555");
const WIT = rgb(1, 1, 1);
const LIJN = rgb(0.85, 0.77, 0.77); // rgba(17,17,17,.18) op het papier

const MM = 72 / 25.4;
const HOOFD = 0.72; // hoogte van een hoofdletter in Inter Tight, als deel van de lettergrootte
const PX = 0.75; // een CSS-pixel in punten
const B = 595.28; // A4
const H = 841.89;
const BALK = 18 * MM;
const LINKS = 18 * MM;
const RECHTS = B - BALK - 16 * MM;
const BREED = RECHTS - LINKS;

const geld = (centen) =>
	new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" }).format(centen / 100).replace(/\s/g, " ");
const datum = (d) =>
	new Intl.DateTimeFormat("nl-NL", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Amsterdam" })
		.format(d)
		.replace(/\//g, "-");
const getal = (n) => new Intl.NumberFormat("nl-NL", { maximumFractionDigits: 2 }).format(n);
const aantal = (r) => [getal(r.aantal ?? 1), r.eenheid].filter(Boolean).join(" ");

// een creditfactuur (factuur.credit = { voor, betaald }) heeft min-bedragen en verwijst naar de
// factuur die hij crediteert; er valt dan niets te betalen
export async function maakPdf(factuur, bedrijf, letters) {
	const credit = factuur.credit;
	const soort = credit ? "Creditfactuur" : "Factuur";
	const doc = await PDFDocument.create();
	doc.registerFontkit(fontkit);
	doc.setTitle(`${soort} ${factuur.nummer} ${bedrijf.naam}`);
	doc.setAuthor(bedrijf.naam);
	const p = doc.addPage([B, H]);
	const f = {};
	for (const [naam, bestand] of Object.entries(letters)) f[naam] = await doc.embedFont(bestand, { subset: true });

	// tekst met optionele letterafstand (in em); x is links, of rechts bij rechts: true
	const breedte = (t, font, grootte, spatie = 0) => font.widthOfTextAtSize(t, grootte) + spatie * grootte * Math.max(t.length - 1, 0);
	function tekst(t, x, y, { font = f.regular, grootte = 10.5, kleur = INKT, rechts = false, spatie = 0 } = {}) {
		if (!t) return;
		if (spatie) p.pushOperators(setCharacterSpacing(spatie * grootte));
		p.drawText(t, { x: rechts ? x - breedte(t, font, grootte, spatie) : x, y, size: grootte, font, color: kleur });
		if (spatie) p.pushOperators(setCharacterSpacing(0));
	}
	const label = (t, x, y, opties = {}) =>
		tekst(t.toUpperCase(), x, y, { font: f.bold, grootte: 8, kleur: ROOD, spatie: 0.12, ...opties });
	const lijn = (y, x1 = LINKS, x2 = RECHTS, kleur = LIJN) =>
		p.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness: 0.75, color: kleur });

	// tekst die over regels loopt; stukken met een eigen letter (vet) blijven in de zin staan
	function alinea(stukken, x, y, max, { grootte = 9.5, regel = grootte * 1.45, kleur = INKT } = {}) {
		const woorden = stukken.flatMap(({ t, font = f.regular }) => t.split(" ").filter(Boolean).map((w) => ({ w, font })));
		let lx = x;
		for (const { w, font } of woorden) {
			const wb = font.widthOfTextAtSize(w, grootte);
			if (lx > x && lx + wb > x + max) {
				lx = x;
				y -= regel;
			}
			p.drawText(w, { x: lx, y, size: grootte, font, color: kleur });
			lx += wb + font.widthOfTextAtSize(" ", grootte);
		}
		return y - regel;
	}
	const regels = (lijst, x, y, { grootte = 10.5, regel = grootte * 1.45 } = {}) =>
		lijst.filter(Boolean).forEach((t, i) => tekst(t, x, y - i * regel, { grootte, font: i === 0 ? f.bold : f.regular }));

	// papier en zijbalk met het factuurnummer
	p.drawRectangle({ x: 0, y: 0, width: B, height: H, color: PAPIER });
	p.drawRectangle({ x: B - BALK, y: 0, width: BALK, height: H, color: ROOD });
	p.pushOperators(setCharacterSpacing(0.02 * 11));
	p.drawText(`${soort} ${factuur.nummer}`, { x: B - BALK / 2 + 11 * 0.36, y: 16 * MM, size: 11, font: f.bold, color: WIT, rotate: degrees(90) });
	p.pushOperators(setCharacterSpacing(0));

	// kop
	let y = H - 18 * MM - 22 * 0.78;
	tekst(bedrijf.naam, LINKS, y, { font: f.extrabold, grootte: 22, spatie: -0.02 });
	tekst(bedrijf.tagline, LINKS, y - 6 * PX - 9 * 1.1, { font: f.medium, grootte: 9, kleur: GRIJS });
	tekst(soort, RECHTS, H - 18 * MM - 30 * 0.78, { font: f.extrabold, grootte: 30, kleur: ROOD, rechts: true, spatie: -0.02 });
	y = H - 18 * MM - 30 - 12 * MM;
	lijn(y);

	// van en aan
	const helft = LINKS + (BREED + 24 * PX) / 2;
	y -= 10 * MM + 8;
	label("Van", LINKS, y);
	label("Aan", helft, y);
	y -= 6 * PX + 12;
	const klant = factuur.klant;
	const van = [bedrijf.naam, bedrijf.eigenaar, ...bedrijf.adres, bedrijf.telefoon, bedrijf.email];
	const aan = [klant.naam, klant.contactpersoon && `t.a.v. ${klant.contactpersoon}`, ...klant.adres, klant.email];
	regels(van, LINKS, y);
	regels(aan, helft, y);
	y -= Math.max(van.filter(Boolean).length, aan.filter(Boolean).length) * 10.5 * 1.45 + 10 * MM - 10.5;

	// factuurgegevens in vier kolommen
	lijn(y);
	const kolom = (BREED - 3 * 16 * PX) / 4;
	[
		["Factuurnummer", factuur.nummer],
		["Factuurdatum", datum(factuur.datum)],
		credit ? ["Crediteert factuur", credit.voor] : ["Vervaldatum", datum(factuur.vervaldatum)],
		factuur.periode && ["Periode", factuur.periode],
		factuur.offerte && ["Offerte", datum(new Date(`${factuur.offerte}T12:00:00Z`))],
	]
		.filter(Boolean)
		.forEach(([l, w], i) => {
		const x = LINKS + i * (kolom + 16 * PX);
		label(l, x, y - 6 * MM - 8);
		tekst(w, x, y - 6 * MM - 8 - 6 * PX - 12, { font: f.semibold });
	});
	y -= 6 * MM * 2 + 8 + 6 * PX + 15;
	lijn(y);

	// regels
	const xBedrag = RECHTS;
	const xTarief = RECHTS - 80;
	const xAantal = RECHTS - 160;
	y -= 10 * MM + 8;
	label("Omschrijving", LINKS, y);
	label("Aantal", xAantal, y, { rechts: true });
	label("Tarief", xTarief, y, { rechts: true });
	label("Bedrag", xBedrag, y, { rechts: true });
	y -= 8 * PX + 3;
	lijn(y, LINKS, RECHTS, INKT);
	const omschrijvingBreed = xAantal - 60 - LINKS;
	// evenveel ruimte boven de hoofdletters als onder de laatste regel, zodat de tekst in het midden staat
	const RUIMTE = 14;
	const rij = (vul) => {
		y -= RUIMTE + 10.5 * HOOFD;
		y = vul(y) + 10.5 * 1.45 - RUIMTE;
		lijn(y);
	};
	for (const r of factuur.regels) {
		rij((top) => {
			let eind = alinea([{ t: r.omschrijving }], LINKS, top, omschrijvingBreed, { grootte: 10.5 });
			// de toelichting klein en grijs eronder
			if (r.toelichting) {
				eind = alinea([{ t: r.toelichting }], LINKS, eind + 10.5 * 1.45 - 9 * 1.45 - 2, omschrijvingBreed, { grootte: 9, kleur: GRIJS });
			}
			tekst(aantal(r), xAantal, top, { rechts: true });
			tekst(geld(r.tarief ?? r.centen), xTarief, top, { rechts: true });
			tekst(geld(r.centen), xBedrag, top, { rechts: true });
			return eind;
		});
	}
	if (factuur.kortingCenten) {
		rij((top) => {
			const omschrijving = [`Korting ${getal(factuur.korting)}%`, factuur.kortingTekst].filter(Boolean).join(" ");
			tekst(`− ${geld(factuur.kortingCenten)}`, xBedrag, top, { rechts: true, kleur: GRIJS });
			return alinea([{ t: omschrijving }], LINKS, top, omschrijvingBreed, { grootte: 10.5, kleur: GRIJS });
		});
	}

	// totalen
	const tLinks = RECHTS - BREED * 0.62;
	y -= 6 * MM + 6 * PX + 10.5;
	for (const [l, w] of [
		["Subtotaal excl. btw", geld(factuur.subtotaal)],
		[`Btw ${factuur.btw}%`, geld(factuur.btwBedrag)],
	]) {
		tekst(l, tLinks, y);
		tekst(w, RECHTS, y, { rechts: true });
		y -= 12 * PX + 10.5 * 1.45 - 3;
	}
	const vak = 13 * 1.45 + 24 * PX;
	y -= vak - 10.5 - 6 * PX + 10; // wat lucht tussen de btw-regel en het zwarte vak
	p.drawRectangle({ x: tLinks, y, width: RECHTS - tLinks, height: vak, color: INKT });
	const midden = y + (vak - 13 * HOOFD) / 2; // tekst verticaal in het midden van het vak
	tekst(credit ? "Totaal" : "Totaal te betalen", tLinks + 14 * PX, midden, { font: f.bold, grootte: 13, kleur: WIT });
	tekst(geld(factuur.totaal), RECHTS - 14 * PX, midden, { font: f.bold, grootte: 13, kleur: WIT, rechts: true });

	// betaallink van Mollie: een rode knop onder het totaal, klikbaar in de PDF
	if (factuur.betaallink && !credit) {
		const knop = 26;
		y -= knop + 8;
		p.drawRectangle({ x: tLinks, y, width: RECHTS - tLinks, height: knop, color: ROOD });
		const t = "Direct online betalen";
		tekst(t, tLinks + (RECHTS - tLinks - breedte(t, f.bold, 10.5)) / 2, y + (knop - 10.5 * HOOFD) / 2, { font: f.bold, grootte: 10.5, kleur: WIT });
		const link = doc.context.register(
			doc.context.obj({
				Type: "Annot",
				Subtype: "Link",
				Rect: [tLinks, y, RECHTS, y + knop],
				Border: [0, 0, 0],
				A: { Type: "Action", S: "URI", URI: PDFString.of(factuur.betaallink) },
			}),
		);
		p.node.set(PDFName.of("Annots"), doc.context.obj([link]));
	}

	// voet: onderaan de pagina, betaalgegevens links en bedrijfsgegevens rechts
	const voetBreed = (BREED - 24 * PX) * (1.3 / 2.3);
	const xRechts = LINKS + voetBreed + 24 * PX;
	const onder = 16 * MM;
	const bedrijfsregels = [`KvK: ${bedrijf.kvk}`, `Btw-id: ${bedrijf.btw}`, `IBAN: ${bedrijf.iban}`];
	let vy = onder + 90;
	tekst(credit ? `Factuur ${credit.voor} vervalt` : "Bedankt voor de fijne samenwerking!", LINKS, vy, { font: f.bold, grootte: 12, kleur: ROOD });
	vy -= 6 * PX + 9.5 * 1.45;
	vy = alinea(
		credit
			? [
					{
						t: credit.betaald
							? `Deze creditfactuur draait factuur ${credit.voor} terug. Je had die al betaald; het bedrag krijg je binnen ${factuur.betaaltermijn ?? 14} dagen van ons terug.`
							: `Deze creditfactuur draait factuur ${credit.voor} terug. Die hoef je dus niet meer te betalen.`,
					},
				]
			: [
					{ t: `Graag het totaalbedrag binnen ${factuur.betaaltermijn ?? 14} dagen overmaken op` },
					{ t: bedrijf.iban, font: f.bold },
					{ t: `t.n.v. ${bedrijf.tnv}, onder vermelding van factuurnummer ${factuur.nummer}.` },
				],
		LINKS,
		vy,
		voetBreed,
	);
	if (factuur.opmerking) alinea([{ t: factuur.opmerking }], LINKS, vy - 6 * PX, voetBreed);
	let ry = onder + 90 - 2;
	for (const r of bedrijfsregels) {
		tekst(r, xRechts, ry, { grootte: 9.5 });
		ry -= 9.5 * 1.45;
	}
	tekst(bedrijf.website, xRechts, ry - 6 * PX, { grootte: 9.5 });

	return doc.save();
}
