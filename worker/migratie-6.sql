-- Eenmalig (december 2026): vaste kosten die pas later voor het eerst afgeschreven worden,
-- bijvoorbeeld een domein dat al een paar jaar vooruit betaald is.
ALTER TABLE kosten ADD COLUMN vanaf TEXT; -- JJJJ-MM-DD van de eerste afschrijving, leeg = gewoon doorlopend
