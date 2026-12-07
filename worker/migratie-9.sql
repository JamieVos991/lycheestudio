-- Eenmalig (december 2026): creditfacturen. Een creditfactuur (soort 'credit') heeft min-bedragen
-- en verwijst naar de factuur die hij crediteert; die krijgt op zijn beurt het nummer van de credit.
ALTER TABLE facturen ADD COLUMN credit_voor TEXT; -- bij een creditfactuur: het nummer dat gecrediteerd wordt
ALTER TABLE facturen ADD COLUMN gecrediteerd_door TEXT; -- bij een gecrediteerde factuur: het nummer van de credit
