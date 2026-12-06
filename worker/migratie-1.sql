-- Eenmalig op een bestaande database (december 2026): adres in losse velden, eigen factuurdatum per klant.
ALTER TABLE klanten ADD COLUMN straat TEXT NOT NULL DEFAULT '';
ALTER TABLE klanten ADD COLUMN postcode TEXT NOT NULL DEFAULT '';
ALTER TABLE klanten ADD COLUMN plaats TEXT NOT NULL DEFAULT '';
ALTER TABLE klanten ADD COLUMN vanaf TEXT NOT NULL DEFAULT '2027-01-01';
UPDATE klanten SET straat = adres;
ALTER TABLE klanten DROP COLUMN adres;
