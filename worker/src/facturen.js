// Maandelijkse facturen. De cron draait elke ochtend: een actieve klant krijgt een factuur op de
// datum van zijn eerste factuur (vanaf) en daarna elke maand op diezelfde dag. Al verstuurde
// facturen worden overgeslagen, dus een mislukte dag wordt de volgende dag vanzelf opnieuw
// geprobeerd, zonder dubbele facturen of gaten in de nummering.
import { maakPdf } from "./pdf.js";
import { LETTERS } from "./fonts.js";
import { maakBetaallink, archiveerBetaallink } from "./mollie.js";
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

// rekent regels om naar een factuur; tarief in centen, korting in procenten over de regels
function reken(regels, btw, korting = 0) {
	const metBedrag = regels.map((r) => ({ ...r, centen: Math.round(r.aantal * r.tarief) }));
	const brutto = metBedrag.reduce((som, r) => som + r.centen, 0);
	const kortingCenten = Math.round((brutto * korting) / 100);
	const subtotaal = brutto - kortingCenten;
	const btwBedrag = Math.round((subtotaal * btw) / 100);
	return { regels: metBedrag, korting, kortingCenten, subtotaal, btw, btwBedrag, totaal: subtotaal + btwBedrag };
}

function metData(factuur, datum, betaaltermijn) {
	const vervaldatum = plusDagen(datum, betaaltermijn);
	return {
		...factuur,
		betaaltermijn,
		datum: new Date(`${datum}T12:00:00Z`),
		vervaldatum: new Date(`${vervaldatum}T12:00:00Z`),
		datumTekst: datum,
		vervaldatumTekst: vervaldatum,
	};
}

export function stelOp(klant, nummer, datum, betaaltermijn) {
	const [jaar, maand] = datum.split("-").map(Number);
	const regels = klant.regels.map((r) => ({ omschrijving: r.omschrijving, aantal: 1, tarief: Math.round(r.bedrag * 100) }));
	return metData({ nummer, klant, periode: maandNaam(jaar, maand), ...reken(regels, klant.btw) }, datum, betaaltermijn);
}

// een losse factuur, bijvoorbeeld de oplevering van een website
export function stelLosOp(klant, nummer, datum, betaaltermijn, invoer) {
	return metData(
		{
			nummer,
			klant,
			offerte: invoer.offerte || null,
			opmerking: invoer.opmerking || "",
			kortingTekst: invoer.kortingTekst || "",
			...reken(invoer.regels, invoer.btw, invoer.korting),
		},
		datum,
		betaaltermijn,
	);
}

// het volgende nummer van dit jaar, bijv. 2026-007, in één atomaire stap; loopt de teller
// achter op de facturen die er al zijn, dan gaat hij verder na de hoogste
async function volgendNummer(env, jaar) {
	const hoogste = "(SELECT COALESCE(MAX(CAST(substr(nummer, 6) AS INTEGER)), 0) FROM facturen WHERE nummer LIKE ?1 || '-%')";
	const { laatste } = await env.DB.prepare(
		`INSERT INTO teller (jaar, laatste) VALUES (?1, ${hoogste} + 1) ON CONFLICT (jaar) DO UPDATE SET laatste = MAX(laatste, ${hoogste}) + 1 RETURNING laatste`,
	)
		.bind(jaar)
		.first();
	return `${jaar}-${String(laatste).padStart(3, "0")}`;
}

export function base64(bytes) {
	let binair = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binair += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binair);
}

export async function stuurMail(env, mail, sleutel) {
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

// maakt de PDF en mailt hem naar de klant, met een kopie naar ons
async function verstuur(env, klant, factuur, sleutel, { onderwerp, waarvoor }) {
	const gegevens = bedrijf(env);
	// een betaallink van Mollie, één keer per factuur; bij een nieuwe poging wordt dezelfde gebruikt
	const rij = await env.DB.prepare("SELECT betaallink FROM facturen WHERE nummer = ?1").bind(factuur.nummer).first();
	let betaallink = rij?.betaallink ?? null;
	if (!betaallink) {
		const link = await maakBetaallink(env, factuur, gegevens.naam);
		if (link) {
			betaallink = link.url;
			await env.DB.prepare("UPDATE facturen SET mollie_id = ?1, betaallink = ?2 WHERE nummer = ?3").bind(link.id, link.url, factuur.nummer).run();
		}
	}
	const pdf = await maakPdf({ ...factuur, betaallink }, gegevens, LETTERS);
	await stuurMail(
		env,
		{
			from: `${gegevens.naam} <${env.AFZENDER_FACTUREN}>`,
			to: [klant.email],
			bcc: [env.ONTVANGER],
			reply_to: gegevens.email,
			subject: `Factuur ${factuur.nummer} van ${gegevens.naam}${onderwerp ? ` (${onderwerp})` : ""}`,
			text: [
				`Beste ${klant.contactpersoon || klant.naam},`,
				"",
				`In de bijlage vind je factuur ${factuur.nummer}${waarvoor ? ` voor ${waarvoor}` : ""}, totaal ${geld(factuur.totaal)}.`,
				`Graag betalen vóór ${datumLang(factuur.vervaldatumTekst)} op ${gegevens.iban} t.n.v. ${gegevens.tnv}, onder vermelding van het factuurnummer.`,
				...(betaallink ? ["", `Liever direct online betalen? Dat kan hier: ${betaallink}`] : []),
				"",
				"Vragen? Beantwoord deze mail.",
				"",
				"Groet,",
				gegevens.naam,
			].join("\n"),
			attachments: [{ filename: `Factuur ${factuur.nummer}.pdf`, content: base64(pdf) }],
		},
		sleutel,
	);
	// de PDF en de bedragen bewaren, voor opnieuw versturen, het btw-overzicht en de export
	await env.DB.prepare("UPDATE facturen SET verstuurd_op = ?1, pdf = ?2, subtotaal = ?3, btw = ?4, btw_bedrag = ?5 WHERE nummer = ?6")
		.bind(new Date().toISOString(), pdf, factuur.subtotaal, factuur.btw, factuur.btwBedrag, factuur.nummer)
		.run();
}

// een al verstuurde factuur nog een keer mailen, precies dezelfde PDF, bijvoorbeeld als de klant hem kwijt is
export async function verstuurOpnieuw(env, nummer) {
	const rij = await env.DB.prepare(
		"SELECT f.nummer, f.totaal, f.vervaldatum, f.betaallink, f.betaald_op, f.pdf, k.naam, k.contactpersoon, k.email FROM facturen f JOIN klanten k ON k.id = f.klant_id WHERE f.nummer = ?1 AND f.verstuurd_op IS NOT NULL",
	)
		.bind(nummer)
		.first();
	if (!rij) return "onbekend";
	if (!rij.pdf) return "geen-pdf";
	const gegevens = bedrijf(env);
	await stuurMail(
		env,
		{
			from: `${gegevens.naam} <${env.AFZENDER_FACTUREN}>`,
			to: [rij.email],
			bcc: [env.ONTVANGER],
			reply_to: gegevens.email,
			subject: `Factuur ${rij.nummer} van ${gegevens.naam} (nogmaals)`,
			text: [
				`Beste ${rij.contactpersoon || rij.naam},`,
				"",
				`Hierbij nogmaals factuur ${rij.nummer}, totaal ${geld(rij.totaal)}.`,
				...(rij.betaald_op
					? ["Deze factuur is al betaald, dank je wel. Je hoeft niets meer te doen."]
					: [
							`Graag betalen vóór ${datumLang(rij.vervaldatum)} op ${gegevens.iban} t.n.v. ${gegevens.tnv}, onder vermelding van het factuurnummer.`,
							...(rij.betaallink ? ["", `Liever direct online betalen? Dat kan hier: ${rij.betaallink}`] : []),
						]),
				"",
				"Vragen? Beantwoord deze mail.",
				"",
				"Groet,",
				gegevens.naam,
			].join("\n"),
			attachments: [{ filename: `Factuur ${rij.nummer}.pdf`, content: base64(new Uint8Array(rij.pdf)) }],
		},
		`opnieuw-${rij.nummer}-${crypto.randomUUID()}`,
	);
	return "verstuurd";
}

// Een creditfactuur voor een verstuurde factuur, bijvoorbeeld bij een fout: dezelfde bedragen
// met een min ervoor, een eigen nummer in dezelfde reeks, en meteen naar de klant. De oude
// factuur blijft staan (geen gat in de nummering) maar telt niet meer als openstaand.
// Geeft { nummer } terug, of { fout } met de reden.
export async function crediteer(env, nummer, datum) {
	const rij = await env.DB.prepare(
		`SELECT f.*, k.naam, k.contactpersoon, k.email, k.straat, k.postcode, k.plaats
		 FROM facturen f JOIN klanten k ON k.id = f.klant_id WHERE f.nummer = ?1 AND f.verstuurd_op IS NOT NULL`,
	)
		.bind(nummer)
		.first();
	if (!rij) return { fout: "onbekend" };
	if (rij.soort === "credit") return { fout: "is-credit" };
	if (rij.gecrediteerd_door) return { fout: "al-gecrediteerd" };

	const klant = klantUitRij({ ...rij, id: rij.klant_id, regels: "[]" });
	const jaar = datum.slice(0, 4);
	const creditNummer = await volgendNummer(env, jaar);
	const sleutel = nieuweSleutel(creditNummer);
	const waarvoor = rij.soort === "maand" && rij.maand ? `maandfactuur ${maandNaam(...rij.maand.split("-").map(Number))}` : rij.omschrijving;
	const factuur = metData(
		{
			nummer: creditNummer,
			klant,
			credit: { voor: nummer, betaald: Boolean(rij.betaald_op) },
			regels: [{ omschrijving: `Creditering van factuur ${nummer}${waarvoor ? ` (${waarvoor})` : ""}`, aantal: 1, tarief: -rij.subtotaal, centen: -rij.subtotaal }],
			subtotaal: -rij.subtotaal,
			btw: rij.btw,
			btwBedrag: -rij.btw_bedrag,
			totaal: -rij.totaal,
		},
		datum,
		Number(env.BETAALTERMIJN),
	);

	const tellerTerug = env.DB.prepare("UPDATE teller SET laatste = laatste - 1 WHERE jaar = ?1 AND laatste = ?2").bind(jaar, Number(creditNummer.slice(5)));
	try {
		await env.DB.prepare(
			`INSERT INTO facturen (nummer, klant_id, klant_naam, soort, omschrijving, totaal, subtotaal, btw, btw_bedrag, datum, vervaldatum, sleutel, credit_voor)
			 VALUES (?1, ?2, ?3, 'credit', ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?10, ?11)`,
		)
			.bind(creditNummer, rij.klant_id, rij.klant_naam, `Creditering van ${nummer}`, factuur.totaal, factuur.subtotaal, rij.btw, factuur.btwBedrag, datum, sleutel, nummer)
			.run();
	} catch (fout) {
		await tellerTerug.run();
		throw fout;
	}

	try {
		const gegevens = bedrijf(env);
		const pdf = await maakPdf(factuur, gegevens, LETTERS);
		await stuurMail(
			env,
			{
				from: `${gegevens.naam} <${env.AFZENDER_FACTUREN}>`,
				to: [klant.email],
				bcc: [env.ONTVANGER],
				reply_to: gegevens.email,
				subject: `Creditfactuur ${creditNummer} voor factuur ${nummer} van ${gegevens.naam}`,
				text: [
					`Beste ${klant.contactpersoon || klant.naam},`,
					"",
					`In factuur ${nummer} zat een fout. In de bijlage vind je creditfactuur ${creditNummer}, die factuur ${nummer} (${geld(rij.totaal)}) terugdraait.`,
					rij.betaald_op
						? `Je had factuur ${nummer} al betaald; het bedrag krijg je van ons terug.`
						: `Factuur ${nummer} hoef je dus niet meer te betalen.`,
					"",
					"Vragen? Beantwoord deze mail.",
					"",
					"Groet,",
					gegevens.naam,
				].join("\n"),
				attachments: [{ filename: `Creditfactuur ${creditNummer}.pdf`, content: base64(pdf) }],
			},
			sleutel,
		);
		await env.DB.batch([
			env.DB.prepare("UPDATE facturen SET verstuurd_op = ?1, pdf = ?2 WHERE nummer = ?3").bind(new Date().toISOString(), pdf, creditNummer),
			env.DB.prepare("UPDATE facturen SET gecrediteerd_door = ?1 WHERE nummer = ?2").bind(creditNummer, nummer),
		]);
	} catch (fout) {
		// niet verstuurd: de creditfactuur verdwijnt weer en het nummer komt vrij
		await env.DB.batch([env.DB.prepare("DELETE FROM facturen WHERE nummer = ?1 AND verstuurd_op IS NULL").bind(creditNummer), tellerTerug]);
		throw fout;
	}

	// de oude factuur hoeft niet meer betaald te worden
	if (!rij.betaald_op) await archiveerBetaallink(env, rij.mollie_id);
	return { nummer: creditNummer };
}

// een eigen sleutel per factuur, zodat een nummer dat na verwijderen terugkomt toch verstuurd wordt
const nieuweSleutel = (nummer) => `factuur-${nummer}-${crypto.randomUUID()}`;

export async function factureer(env, klant, datum) {
	const maand = datum.slice(0, 7);
	const bestaand = await env.DB.prepare("SELECT nummer, sleutel, verstuurd_op FROM facturen WHERE klant_id = ?1 AND maand = ?2")
		.bind(klant.id, maand)
		.first();
	if (bestaand?.verstuurd_op) return null;

	// een nummer dat al vergeven is maar waarvan het versturen mislukte, wordt hergebruikt
	const nummer = bestaand?.nummer ?? (await volgendNummer(env, datum.slice(0, 4)));
	const sleutel = bestaand?.sleutel ?? nieuweSleutel(nummer);
	const factuur = stelOp(klant, nummer, datum, Number(env.BETAALTERMIJN));
	if (!bestaand) {
		await env.DB.prepare(
			"INSERT INTO facturen (nummer, klant_id, klant_naam, soort, maand, totaal, datum, vervaldatum, sleutel) VALUES (?1, ?2, ?3, 'maand', ?4, ?5, ?6, ?7, ?8)",
		)
			.bind(nummer, klant.id, klant.naam, maand, factuur.totaal, datum, factuur.vervaldatumTekst, sleutel)
			.run();
	}
	await verstuur(env, klant, factuur, sleutel, { onderwerp: factuur.periode, waarvoor: factuur.periode });
	return nummer;
}

// een losse factuur gaat meteen weg; lukt dat niet, dan verdwijnt hij weer en komt het nummer vrij
export async function verstuurLos(env, klant, invoer, datum) {
	const jaar = datum.slice(0, 4);
	const nummer = await volgendNummer(env, jaar);
	const sleutel = nieuweSleutel(nummer);
	const factuur = stelLosOp(klant, nummer, datum, Number(env.BETAALTERMIJN), invoer);
	const tellerTerug = env.DB.prepare("UPDATE teller SET laatste = laatste - 1 WHERE jaar = ?1 AND laatste = ?2").bind(jaar, Number(nummer.slice(5)));
	try {
		await env.DB.prepare(
			"INSERT INTO facturen (nummer, klant_id, klant_naam, soort, omschrijving, totaal, datum, vervaldatum, sleutel) VALUES (?1, ?2, ?3, 'los', ?4, ?5, ?6, ?7, ?8)",
		)
			.bind(nummer, klant.id, klant.naam, invoer.regels[0].omschrijving, factuur.totaal, datum, factuur.vervaldatumTekst, sleutel)
			.run();
	} catch (fout) {
		await tellerTerug.run();
		throw fout;
	}
	try {
		await verstuur(env, klant, factuur, sleutel, { onderwerp: "", waarvoor: invoer.regels[0].omschrijving.toLowerCase() });
	} catch (fout) {
		// niet verstuurd: de factuur verdwijnt weer en het nummer komt vrij
		const { mollie_id } = (await env.DB.prepare("SELECT mollie_id FROM facturen WHERE nummer = ?1").bind(nummer).first()) ?? {};
		await archiveerBetaallink(env, mollie_id);
		await env.DB.batch([env.DB.prepare("DELETE FROM facturen WHERE nummer = ?1 AND verstuurd_op IS NULL").bind(nummer), tellerTerug]);
		throw fout;
	}
	return nummer;
}

export async function maandrun(env) {
	const datum = vandaag();
	const missend = ontbrekend(env);
	if (missend.length) throw new Error(`bedrijfsgegevens ontbreken in wrangler.toml: ${missend.join(", ")}`);

	// klanten die deze maand overgeslagen zijn, krijgen geen factuur
	const { results } = await env.DB.prepare(
		"SELECT * FROM klanten WHERE actief = 1 AND id NOT IN (SELECT klant_id FROM overslaan WHERE maand = ?1)",
	)
		.bind(datum.slice(0, 7))
		.all();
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
