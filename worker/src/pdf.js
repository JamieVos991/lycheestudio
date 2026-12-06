// Maakt de PDF van één factuur (A4) met pdf-lib, dat ook in een Worker draait.
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const ZWART = rgb(0.1, 0.1, 0.1);
const GRIJS = rgb(0.45, 0.45, 0.45);
const LIJN = rgb(0.85, 0.85, 0.85);
const MARGE = 56;

// Intl zet een harde spatie na het euroteken; gewone spatie is veiliger voor het lettertype
const geld = (centen) =>
	new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" }).format(centen / 100).replace(/\s/g, " ");
const datum = (d) =>
	new Intl.DateTimeFormat("nl-NL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Amsterdam" }).format(d);

export async function maakPdf(factuur, bedrijf) {
	const doc = await PDFDocument.create();
	doc.setTitle(`Factuur ${factuur.nummer}`);
	doc.setAuthor(bedrijf.naam);
	const pagina = doc.addPage([595.28, 841.89]);
	const gewoon = await doc.embedFont(StandardFonts.Helvetica);
	const vet = await doc.embedFont(StandardFonts.HelveticaBold);
	const rechterkant = pagina.getWidth() - MARGE;

	function tekst(inhoud, x, y, { font = gewoon, grootte = 10, kleur = ZWART, rechts = false } = {}) {
		const breedte = font.widthOfTextAtSize(inhoud, grootte);
		pagina.drawText(inhoud, { x: rechts ? x - breedte : x, y, size: grootte, font, color: kleur });
	}
	const lijn = (y) => pagina.drawLine({ start: { x: MARGE, y }, end: { x: rechterkant, y }, thickness: 0.75, color: LIJN });

	// kop: eigen gegevens rechts, titel links
	let y = 780;
	tekst("FACTUUR", MARGE, y, { font: vet, grootte: 24 });
	[bedrijf.naam, ...bedrijf.adres, bedrijf.email, `KvK ${bedrijf.kvk}`, `Btw ${bedrijf.btw}`].forEach((regel, i) => {
		tekst(regel, rechterkant, y + 8 - i * 13, { font: i === 0 ? vet : gewoon, grootte: 9, kleur: i === 0 ? ZWART : GRIJS, rechts: true });
	});

	// klant en factuurgegevens
	y = 660;
	tekst("Aan", MARGE, y, { grootte: 9, kleur: GRIJS });
	const klant = factuur.klant;
	[klant.naam, klant.contactpersoon && `t.a.v. ${klant.contactpersoon}`, ...klant.adres].filter(Boolean).forEach((regel, i) => {
		tekst(regel, MARGE, y - 15 - i * 13, { font: i === 0 ? vet : gewoon });
	});
	[
		["Factuurnummer", factuur.nummer],
		["Factuurdatum", datum(factuur.datum)],
		["Vervaldatum", datum(factuur.vervaldatum)],
		["Periode", factuur.periode],
	].forEach(([label, waarde], i) => {
		tekst(label, 340, y - i * 15, { grootte: 9, kleur: GRIJS });
		tekst(waarde, rechterkant, y - i * 15, { rechts: true });
	});

	// regels
	y = 540;
	tekst("Omschrijving", MARGE, y, { font: vet, grootte: 9 });
	tekst("Bedrag", rechterkant, y, { font: vet, grootte: 9, rechts: true });
	lijn(y - 8);
	y -= 26;
	for (const regel of factuur.regels) {
		tekst(regel.omschrijving, MARGE, y);
		tekst(geld(regel.centen), rechterkant, y, { rechts: true });
		y -= 20;
	}
	lijn(y + 8);

	// totalen
	y -= 12;
	[
		["Subtotaal", geld(factuur.subtotaal)],
		[`Btw ${factuur.btw}%`, geld(factuur.btwBedrag)],
	].forEach(([label, waarde]) => {
		tekst(label, 340, y, { kleur: GRIJS });
		tekst(waarde, rechterkant, y, { rechts: true });
		y -= 18;
	});
	tekst("Totaal", 340, y - 4, { font: vet, grootte: 12 });
	tekst(geld(factuur.totaal), rechterkant, y - 4, { font: vet, grootte: 12, rechts: true });

	// betaalinstructie
	y -= 70;
	lijn(y + 20);
	tekst(
		`Graag ${geld(factuur.totaal)} overmaken vóór ${datum(factuur.vervaldatum)} op ${bedrijf.iban} t.n.v. ${bedrijf.naam},`,
		MARGE,
		y,
		{ grootte: 9, kleur: GRIJS },
	);
	tekst(`onder vermelding van factuurnummer ${factuur.nummer}.`, MARGE, y - 13, { grootte: 9, kleur: GRIJS });

	return doc.save();
}
