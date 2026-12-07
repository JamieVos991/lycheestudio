-- Eenmalig (december 2026): betalingsherinneringen. De cron stuurt 7 dagen na de vervaldatum
-- een eerste en na 21 dagen een tweede herinnering; hier staat wanneer.
ALTER TABLE facturen ADD COLUMN herinnering1_op TEXT;
ALTER TABLE facturen ADD COLUMN herinnering2_op TEXT;
