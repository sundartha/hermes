SET lock_timeout = '10s';
SET statement_timeout = '12s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS stripe_kunde_abgleich_offen_idx ON stripe_kunde_abgleich (naechster_versuch_am) WHERE gelesen_am is null or gelesen_am < gemeldet_am;
