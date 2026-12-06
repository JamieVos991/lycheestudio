-- Eenmalig (december 2026): losse facturen, zoals een opleverfactuur, naast de maandfacturen.
-- De tabel wordt opnieuw opgebouwd omdat maand leeg mag zijn bij een losse factuur.
CREATE TABLE facturen_nieuw (
	nummer TEXT PRIMARY KEY,
	klant_id TEXT NOT NULL,
	klant_naam TEXT NOT NULL,
	soort TEXT NOT NULL DEFAULT 'maand', -- maand of los
	maand TEXT, -- 2026-11 bij een maandfactuur, leeg bij een losse factuur
	omschrijving TEXT NOT NULL DEFAULT '', -- korte omschrijving voor de lijst, bij een losse factuur
	totaal INTEGER NOT NULL,
	datum TEXT NOT NULL,
	vervaldatum TEXT NOT NULL,
	sleutel TEXT, -- unieke sleutel voor Resend, zodat een hergebruikt nummer toch verstuurd wordt
	verstuurd_op TEXT,
	betaald_op TEXT,
	UNIQUE (klant_id, maand)
);
INSERT INTO facturen_nieuw (nummer, klant_id, klant_naam, maand, totaal, datum, vervaldatum, verstuurd_op, betaald_op)
	SELECT nummer, klant_id, klant_naam, maand, totaal, datum, vervaldatum, verstuurd_op, betaald_op FROM facturen;
DROP TABLE facturen;
ALTER TABLE facturen_nieuw RENAME TO facturen;
