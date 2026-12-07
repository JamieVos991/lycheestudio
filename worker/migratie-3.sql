-- Eenmalig (december 2026): een geplande maandfactuur kunnen overslaan vanuit de agenda.
CREATE TABLE IF NOT EXISTS overslaan (
	klant_id TEXT NOT NULL,
	maand TEXT NOT NULL, -- 2027-01: die maand krijgt de klant geen automatische factuur
	PRIMARY KEY (klant_id, maand)
);
