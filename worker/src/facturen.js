// Maandelijkse facturen. De cron draait elke ochtend: een actieve klant krijgt een factuur op de
// datum van zijn eerste factuur (vanaf) en daarna elke maand op diezelfde dag. Al verstuurde
// facturen worden overgeslagen, dus een mislukte dag wordt de volgende dag vanzelf opnieuw
// geprobeerd, zonder dubbele facturen of gaten in de nummering.
import { maakPdf } from "./pdf.js";
import { LETTERS } from "./fonts.js";
import { vandaag, plusDagen, opDag, datumLang, maandNaam, geld } from "./tijd.js";

export function bedrijf(env) {
	return {
		naam: env.BEDRIJF_NAAM,
		adres: String(env.BEDRIJF_ADRES ?? "").split("\n").filter(Boolean),
		email: env.BEDRIJF_EMAIL,
		kvk: env.BEDRIJF_KVK,
		btw: env.BEDRIJF_BTW,
		iban: env.BEDRIJF_IBAN,
		tnv: env.BEDRIJF_TNV || env.BEDRIJF_NAAM,
		eigenaar: env.BEDRIJF_EIGENAAR,
		telefoon: env.BEDRIJF_TELEFOON,
		tagline: env.BEDRIJF_TAGLINE,
		website: env.BEDRIJF_WEBSITE,
	};
}

// halve gegevens horen niet op een factuur
export function ontbrekend(env) {
	const gegevens = bedrijf(env);
	return ["naam", "adres", "email", "kvk", "btw", "iban"].filter((veld) => !gegevens[veld]?.length || String(gegevens[veld]).includes("VUL IN"));
}

export const klantUitRij = (rij) => ({
	...rij,
	adres: [rij.straat, `${rij.postcode} ${rij.plaats}`.trim()].filter(Boolean),
	regels: JSON.parse(rij.regels),
	actief: rij.actief === 1,
});

// de factuurdag van een klant in de maand van een datum; de 31e wordt in februari de 28e
export const factuurdagIn = (klant, iso) =>
	opDag(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(klant.vanaf.slice(8, 10)));

// is de factuur van deze maand aan de beurt (vandaag, of eerder deze maand en toen mislukt)?
export const isAanDeBeurt = (klant, iso) => iso >= klant.vanaf && iso >= factuurdagIn(klant, iso);

export function stelOp(klant, nummer, datum, betaaltermijn) {
	const [jaar, maand] = datum.split("-").map(Number);
	const regels = klant.regels.map((r) => ({ omschrijving: r.omschrijving, centen: Math.round(r.bedrag * 100) }));
	const subtotaal = regels.reduce((som, r) => som + r.centen, 0);
	const btwBedrag = Math.round((subtotaal * klant.btw) / 100);
	const vervaldatum = plusDagen(datum, betaaltermijn);
	return {
		nummer,
		klant,
		periode: maandNaam(jaar, maand),
		regels,
		subtotaal,
		btw: klant.btw,
		btwBedrag,
		totaal: subtotaal + btwBedrag,
		datum: new Date(`${datum}T12:00:00Z`),
		vervaldatum: new Date(`${vervaldatum}T12:00:00Z`),
		datumTekst: datum,
		vervaldatumTekst: vervaldatum,
	};
}

// het volgende nummer van dit jaar, bijv. 2026-0007, in één atomaire stap
async function volgendNummer(env, jaar) {
	const { laatste } = await env.DB.prepare(
		"INSERT INTO teller (jaar, laatste) VALUES (?1, 1) ON CONFLICT (jaar) DO UPDATE SET laatste = laatste + 1 RETURNING laatste",
	)
		.bind(jaar)
		.first();
	return `${jaar}-${String(laatste).padStart(4, "0")}`;
}

function base64(bytes) {
	let binair = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binair += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binair);
}

async function stuurMail(env, mail, sleutel) {
	const res = await fetch("https://api.resend.com/emails", {
		method: "POST",
		headers: {
			Authorization: `Bearer ${env.RESEND_API_KEY}`,
			"Content-Type": "application/json",
			...(sleutel && { "Idempotency-Key": sleutel }), // Resend verstuurt dezelfde sleutel maar één keer
		},
		body: JSON.stringify(mail),
	});
	if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
}

export async function factureer(env, klant, datum) {
	const maand = datum.slice(0, 7);
	const bestaand = await env.DB.prepare("SELECT nummer, verstuurd_op FROM facturen WHERE klant_id = ?1 AND maand = ?2")
		.bind(klant.id, maand)
		.first();
	if (bestaand?.verstuurd_op) return null;

	// een nummer dat al vergeven is maar waarvan het versturen mislukte, wordt hergebruikt
	const nummer = bestaand?.nummer ?? (await volgendNummer(env, datum.slice(0, 4)));
	const factuur = stelOp(klant, nummer, datum, Number(env.BETAALTERMIJN));
	if (!bestaand) {
		await env.DB.prepare(
			"INSERT INTO facturen (nummer, klant_id, klant_naam, maand, totaal, datum, vervaldatum) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
		)
			.bind(nummer, klant.id, klant.naam, maand, factuur.totaal, datum, factuur.vervaldatumTekst)
			.run();
	}

	const gegevens = bedrijf(env);
	const pdf = await maakPdf(factuur, gegevens, LETTERS);
	await stuurMail(
		env,
		{
			from: `${gegevens.naam} <${env.AFZENDER_FACTUREN}>`,
			to: [klant.email],
			bcc: [env.ONTVANGER],
			reply_to: gegevens.email,
			subject: `Factuur ${nummer} van ${gegevens.naam} (${factuur.periode})`,
			text: [
				`Beste ${klant.contactpersoon || klant.naam},`,
				"",
				`In de bijlage vind je factuur ${nummer} voor ${factuur.periode}, totaal ${geld(factuur.totaal)}.`,
				`Graag betalen vóór ${datumLang(factuur.vervaldatumTekst)} op ${gegevens.iban} t.n.v. ${gegevens.tnv}, onder vermelding van het factuurnummer.`,
				"",
				"Vragen? Beantwoord deze mail.",
				"",
				"Groet,",
				gegevens.naam,
			].join("\n"),
			attachments: [{ filename: `Factuur ${nummer}.pdf`, content: base64(pdf) }],
		},
		`factuur-${nummer}`,
	);
	await env.DB.prepare("UPDATE facturen SET verstuurd_op = ?1 WHERE nummer = ?2").bind(new Date().toISOString(), nummer).run();
	return nummer;
}

export async function maandrun(env) {
	const datum = vandaag();
	const missend = ontbrekend(env);
	if (missend.length) throw new Error(`bedrijfsgegevens ontbreken in wrangler.toml: ${missend.join(", ")}`);

	const { results } = await env.DB.prepare("SELECT * FROM klanten WHERE actief = 1").all();
	const fouten = [];
	for (const klant of results.map(klantUitRij).filter((k) => isAanDeBeurt(k, datum))) {
		try {
			const nummer = await factureer(env, klant, datum);
			if (nummer) console.log(`factuur ${nummer} verstuurd naar ${klant.id}`);
		} catch (fout) {
			console.error(`factuur voor ${klant.id} mislukt`, fout);
			fouten.push(`${klant.naam}: ${fout.message}`);
		}
	}

	if (fouten.length) {
		await stuurMail(env, {
			from: `Facturen <${env.AFZENDER_FACTUREN}>`,
			to: [env.ONTVANGER],
			subject: `Facturen ${maandNaam(...datum.split("-").map(Number))}: ${fouten.length} mislukt`,
			text: `Deze facturen zijn niet verstuurd, morgen wordt het opnieuw geprobeerd:\n\n${fouten.join("\n")}`,
		}).catch((fout) => console.error("foutmelding versturen mislukt", fout));
		throw new Error(`${fouten.length} facturen mislukt`);
	}
}
