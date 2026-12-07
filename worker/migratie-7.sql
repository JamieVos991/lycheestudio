-- Eenmalig (december 2026):
-- 1. De verstuurde PDF en de btw-bedragen bij elke factuur, voor opnieuw versturen,
--    het btw-overzicht en de export voor de boekhouder.
ALTER TABLE facturen ADD COLUMN pdf BLOB; -- precies de PDF die de klant kreeg
ALTER TABLE facturen ADD COLUMN subtotaal INTEGER; -- centen zonder btw
ALTER TABLE facturen ADD COLUMN btw INTEGER; -- tarief: 21, 9 of 0
ALTER TABLE facturen ADD COLUMN btw_bedrag INTEGER; -- centen
-- oudere facturen: uitgaan van 21% btw
UPDATE facturen SET btw = 21, subtotaal = CAST(ROUND(totaal * 100.0 / 121) AS INTEGER) WHERE subtotaal IS NULL;
UPDATE facturen SET btw_bedrag = totaal - subtotaal WHERE btw_bedrag IS NULL;

-- 2. Inlogcodes per mail (tweede stap bij inloggen).
CREATE TABLE IF NOT EXISTS inlogcodes (
	id TEXT PRIMARY KEY,
	code_hash TEXT NOT NULL,
	verloopt INTEGER NOT NULL, -- unix-seconden
	pogingen INTEGER NOT NULL DEFAULT 0
);

-- 3. Nummering met 3 cijfers, verder na de laatste handgemaakte factuur 2026-001.
-- Staan er nog facturen van dit jaar met een hoger nummer, dan gaat de Worker daar vanzelf na verder.
INSERT INTO teller (jaar, laatste) VALUES ('2026', 1) ON CONFLICT (jaar) DO UPDATE SET laatste = 1;
