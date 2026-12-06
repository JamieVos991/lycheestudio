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

-- elke klant krijgt per maand hooguit één factuur
CREATE TABLE IF NOT EXISTS facturen (
	nummer TEXT PRIMARY KEY, -- 2026-0001
	klant_id TEXT NOT NULL,
	klant_naam TEXT NOT NULL, -- zoals op de factuur, ook als de klant later wijzigt
	maand TEXT NOT NULL, -- 2026-11
	totaal INTEGER NOT NULL, -- centen, inclusief btw
	datum TEXT NOT NULL, -- 2026-11-01
	vervaldatum TEXT NOT NULL,
	verstuurd_op TEXT, -- leeg zolang het versturen niet gelukt is
	betaald_op TEXT,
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
	actief INTEGER NOT NULL DEFAULT 1
);
