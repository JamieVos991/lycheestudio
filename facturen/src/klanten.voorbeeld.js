// Kopieer dit bestand naar klanten.js en vul je eigen gegevens in.
// klanten.js staat niet in git: er staan adressen en bedragen van klanten in.

export const bedrijf = {
	naam: "Lychees Studio",
	adres: ["Straat 1", "1234 AB Plaats"],
	email: "hallo@lychees.studio",
	kvk: "VUL IN",
	btw: "VUL IN", // btw-identificatienummer, bijv. NL000000000B01
	iban: "VUL IN",
};

// Elke actieve klant krijgt op de 1e van de maand een factuur voor die maand.
// id: kort en vast, wordt gebruikt om dubbel versturen te voorkomen. Niet wijzigen na de eerste factuur.
// btw: percentage (21, 9 of 0). Bedragen zijn exclusief btw.
export const klanten = [
	{
		id: "voorbeeld",
		actief: false,
		naam: "Voorbeeld B.V.",
		contactpersoon: "Sam de Vries",
		email: "administratie@voorbeeld.nl",
		adres: ["Voorbeeldweg 10", "1000 AA Amsterdam"],
		btw: 21,
		regels: [
			{ omschrijving: "Onderhoud en hosting website", bedrag: 49.95 },
			{ omschrijving: "Social media beheer", bedrag: 250 },
		],
	},
];
