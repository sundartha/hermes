SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Bis #9697 wurde die eigene Nummer eingetippt und nie geprüft. Jeder Kunde verbindet sein Handy neu per Anruf.
UPDATE tenant SET private_number = NULL WHERE private_number IS NOT NULL;
