// Datums volgens de Nederlandse klok, als tekst JJJJ-MM-DD

export const ZONE = "Europe/Amsterdam";

export function vandaag(nu = new Date()) {
	return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: ZONE }).format(nu);
}

// rekent met datums als UTC-middag, zodat zomertijd nooit een dag verschuift
const alsDatum = (iso) => new Date(`${iso}T12:00:00Z`);
const alsTekst = (d) => d.toISOString().slice(0, 10);

export const plusDagen = (iso, dagen) => alsTekst(new Date(alsDatum(iso).getTime() + dagen * 86400000));

// dag 31 in een korte maand wordt de laatste dag van die maand
export function opDag(jaar, maand, dag) {
	const laatste = new Date(Date.UTC(jaar, maand, 0)).getUTCDate();
	return alsTekst(new Date(Date.UTC(jaar, maand - 1, Math.min(dag, laatste), 12)));
}

export const datumLang = (iso) =>
	new Intl.DateTimeFormat("nl-NL", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(alsDatum(iso));

export const maandNaam = (jaar, maand) =>
	new Intl.DateTimeFormat("nl-NL", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(jaar, maand - 1, 15)));

export const geld = (centen, valuta = "EUR") =>
	new Intl.NumberFormat("nl-NL", { style: "currency", currency: valuta }).format(centen / 100).replace(/\s/g, " ");
