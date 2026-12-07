-- Eenmalig (december 2026): een betaallink van Mollie bij elke factuur.
ALTER TABLE facturen ADD COLUMN mollie_id TEXT; -- pl_..., de betaallink bij Mollie
ALTER TABLE facturen ADD COLUMN betaallink TEXT; -- de link die de klant in mail en PDF krijgt
