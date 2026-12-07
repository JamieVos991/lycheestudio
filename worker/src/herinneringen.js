// Betalingsherinneringen. De cron kijkt elke ochtend naar openstaande facturen: 7 dagen na de
// vervaldatum gaat er een vriendelijke herinnering uit, na 21 dagen een tweede. Elke herinnering
// gaat één keer (kolommen herinnering1_op en herinnering2_op), met de PDF en de betaallink erbij.
// Uitzetten: HERINNERINGEN = "uit" in wrangler.toml.
import { bedrijf, stuurMail, base64 } from "./facturen.js";
import { vandaag, plusDagen, datumLang, geld } from "./tijd.js";

export const NA_DAGEN = { 1: 7, 2: 21 };

// welke herinnering een openstaande factuur vandaag krijgt, of null
export function herinneringVoor(factuur, nu) {
	if (factuur.betaald_op || factuur.soort === "credit" || factuur.gecrediteerd_door) return null;
	if (!factuur.herinnering1_op && plusDagen(factuur.vervaldatum, NA_DAGEN[1]) <= nu) return 1;
	if (factuur.herinnering1_op && !factuur.herinnering2_op && plusDagen(factuur.vervaldatum, NA_DAGEN[2]) <= nu) return 2;
	return null;
}

// de datum waarop de volgende herinnering gepland staat, voor de agenda
export function volgendeHerinnering(factuur) {
	if (factuur.betaald_op || factuur.herinnering2_op || factuur.soort === "credit" || factuur.gecrediteerd_door) return null;
	return { stap: factuur.herinnering1_op ? 2 : 1, datum: plusDagen(factuur.vervaldatum, NA_DAGEN[factuur.herinnering1_op ? 2 : 1]) };
}

function tekst(stap, rij, gegevens) {
	const betalen = [
		`Je kunt het bedrag overmaken op ${gegevens.iban} t.n.v. ${gegevens.tnv}, onder vermelding van ${rij.nummer}.`,
		...(rij.betaallink ? ["", `Direct online betalen kan ook: ${rij.betaallink}`] : []),
	];
	const aanhef = `Beste ${rij.contactpersoon || rij.naam},`;
	const slot = ["", "Heb je inmiddels betaald? Dan kruisen onze mails elkaar en kun je deze negeren.", "Vragen? Beantwoord deze mail.", "", "Groet,", gegevens.naam];
	if (stap === 1) {
		return [
			aanhef,
			"",
			`Factuur ${rij.nummer} van ${geld(rij.totaal)} had op ${datumLang(rij.vervaldatum)} betaald moeten zijn, maar ik heb nog niets ontvangen. Misschien is hij tussen wal en schip geraakt, daarom stuur ik hem hierbij nog een keer mee.`,
			"",
			...betalen,
			...slot,
		].join("\n");
	}
	return [
		aanhef,
		"",
		`Factuur ${rij.nummer} van ${geld(rij.totaal)} staat nog open; de vervaldatum was ${datumLang(rij.vervaldatum)} en ik stuurde eerder al een herinnering. Wil je het bedrag binnen 7 dagen betalen?`,
		"",
		...betalen,
		"",
		"Lukt dat niet, laat het me dan even weten, dan zoeken we samen een oplossing.",
		...slot,
	].join("\n");
}

export async function stuurHerinneringen(env) {
	if (env.HERINNERINGEN === "uit") return;
	const nu = vandaag();
	const { results } = await env.DB.prepare(
		`SELECT f.nummer, f.soort, f.gecrediteerd_door, f.totaal, f.vervaldatum, f.betaallink, f.betaald_op, f.sleutel, f.herinnering1_op, f.herinnering2_op, f.pdf,
		        k.naam, k.contactpersoon, k.email
		 FROM facturen f JOIN klanten k ON k.id = f.klant_id
		 WHERE f.verstuurd_op IS NOT NULL AND f.betaald_op IS NULL AND f.herinnering2_op IS NULL AND f.vervaldatum <= ?1
		   AND f.soort != 'credit' AND f.gecrediteerd_door IS NULL`,
	)
		.bind(plusDagen(nu, -NA_DAGEN[1]))
		.all();

	const gegevens = bedrijf(env);
	const fouten = [];
	for (const rij of results) {
		const stap = herinneringVoor(rij, nu);
		if (!stap) continue;
		try {
			await stuurMail(
				env,
				{
					from: `${gegevens.naam} <${env.AFZENDER_FACTUREN}>`,
					to: [rij.email],
					bcc: [env.ONTVANGER],
					reply_to: gegevens.email,
					subject: `${stap === 1 ? "Herinnering" : "Tweede herinnering"}: factuur ${rij.nummer} van ${gegevens.naam}`,
					text: tekst(stap, rij, gegevens),
					...(rij.pdf && { attachments: [{ filename: `Factuur ${rij.nummer}.pdf`, content: base64(new Uint8Array(rij.pdf)) }] }),
				},
				// gaat een dag mis en de volgende dag opnieuw, dan verstuurt Resend hem toch maar één keer
				`herinnering${stap}-${rij.sleutel ?? rij.nummer}`,
			);
			await env.DB.prepare(`UPDATE facturen SET herinnering${stap}_op = ?1 WHERE nummer = ?2`).bind(nu, rij.nummer).run();
			console.log(`herinnering ${stap} voor ${rij.nummer} verstuurd`);
		} catch (fout) {
			console.error(`herinnering voor ${rij.nummer} mislukt`, fout);
			fouten.push(`${rij.nummer} (${rij.naam}): ${fout.message}`);
		}
	}

	if (fouten.length) {
		await stuurMail(env, {
			from: `Facturen <${env.AFZENDER_FACTUREN}>`,
			to: [env.ONTVANGER],
			subject: `Herinneringen: ${fouten.length} mislukt`,
			text: `Deze herinneringen zijn niet verstuurd, morgen wordt het opnieuw geprobeerd:\n\n${fouten.join("\n")}`,
		}).catch((fout) => console.error("foutmelding versturen mislukt", fout));
	}
}
