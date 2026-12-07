-- Database van de beheerpagina (Cloudflare D1). Eenmalig uitvoeren, zie README.md.

CREATE TABLE IF NOT EXISTS klanten (
	id TEXT PRIMARY KEY,
	naam TEXT NOT NULL,
	contactpersoon TEXT NOT NULL DEFAULT '',
	email TEXT NOT NULL,
	straat TEXT NOT NULL DEFAULT '', -- straat en huisnummer
	postcode TEXT NOT NULL DEFAULT '',
	plaats TEXT NOT NULL DEFAULT '',
	vanaf TEXT NOT NULL, -- eerste factuur, 2027-01-15; daarna elke maand op die dag
	btw INTEGER NOT NULL DEFAULT 21, -- 0, 9 of 21
	regels TEXT NOT NULL DEFAULT '[]', -- JSON: [{ "omschrijving": "...", "bedrag": 49.95 }], exclusief btw
	actief INTEGER NOT NULL DEFAULT 1
);

-- maandfacturen (hooguit één per klant per maand) en losse facturen, zoals een opleverfactuur
CREATE TABLE IF NOT EXISTS facturen (
	nummer TEXT PRIMARY KEY, -- 2026-0001
	klant_id TEXT NOT NULL,
	klant_naam TEXT NOT NULL, -- zoals op de factuur, ook als de klant later wijzigt
	soort TEXT NOT NULL DEFAULT 'maand', -- maand, los of credit
	maand TEXT, -- 2026-11 bij een maandfactuur, leeg bij een losse factuur
	omschrijving TEXT NOT NULL DEFAULT '', -- korte omschrijving voor de lijst, bij een losse factuur
	totaal INTEGER NOT NULL, -- centen, inclusief btw
	datum TEXT NOT NULL, -- 2026-11-01
	vervaldatum TEXT NOT NULL,
	sleutel TEXT, -- unieke sleutel voor Resend, zodat een hergebruikt nummer toch verstuurd wordt
	mollie_id TEXT, -- pl_..., de betaallink bij Mollie (als MOLLIE_API_KEY gezet is)
	betaallink TEXT, -- de link die de klant in mail en PDF krijgt
	verstuurd_op TEXT, -- leeg zolang het versturen niet gelukt is
	betaald_op TEXT,
	betaald_via TEXT, -- mollie als de betaallink betaald is, leeg als je hem zelf afvinkt
	pdf BLOB, -- precies de PDF die de klant kreeg
	subtotaal INTEGER, -- centen zonder btw
	btw INTEGER, -- tarief: 21, 9 of 0
	btw_bedrag INTEGER, -- centen
	herinnering1_op TEXT, -- eerste betalingsherinnering, 7 dagen na de vervaldatum
	herinnering2_op TEXT, -- tweede, na 21 dagen
	credit_voor TEXT, -- bij een creditfactuur (soort 'credit'): het nummer dat gecrediteerd wordt
	gecrediteerd_door TEXT, -- bij een gecrediteerde factuur: het nummer van de credit
	UNIQUE (klant_id, maand)
);

CREATE TABLE IF NOT EXISTS teller (
	jaar TEXT PRIMARY KEY,
	laatste INTEGER NOT NULL
);

-- vaste kosten zoals abonnementen
CREATE TABLE IF NOT EXISTS kosten (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	naam TEXT NOT NULL,
	bedrag INTEGER NOT NULL, -- centen in de eigen valuta
	valuta TEXT NOT NULL DEFAULT 'EUR', -- EUR of USD
	periode TEXT NOT NULL DEFAULT 'maand', -- maand of jaar
	dag INTEGER NOT NULL DEFAULT 1, -- dag van afschrijven
	maand INTEGER, -- maand van afschrijven, alleen bij periode jaar
	vanaf TEXT, -- eerste afschrijving (JJJJ-MM-DD), leeg = gewoon doorlopend
	actief INTEGER NOT NULL DEFAULT 1
);

-- maanden waarin een klant geen automatische factuur krijgt (overgeslagen in de agenda)
CREATE TABLE IF NOT EXISTS overslaan (
	klant_id TEXT NOT NULL,
	maand TEXT NOT NULL, -- 2027-01
	PRIMARY KEY (klant_id, maand)
);

-- inlogcodes per mail, de tweede stap bij inloggen
CREATE TABLE IF NOT EXISTS inlogcodes (
	id TEXT PRIMARY KEY,
	code_hash TEXT NOT NULL,
	verloopt INTEGER NOT NULL, -- unix-seconden
	pogingen INTEGER NOT NULL DEFAULT 0
);
