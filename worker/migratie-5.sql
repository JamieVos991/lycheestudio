-- Eenmalig (december 2026): onthouden of een factuur via Mollie betaald is.
ALTER TABLE facturen ADD COLUMN betaald_via TEXT; -- 'mollie' als de betaallink betaald is, leeg als je hem zelf afvinkt
-- de facturen die nu al via de webhook op betaald staan
UPDATE facturen SET betaald_via = 'mollie' WHERE mollie_id IS NOT NULL AND betaald_op IS NOT NULL;
