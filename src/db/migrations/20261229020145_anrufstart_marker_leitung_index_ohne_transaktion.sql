SET lock_timeout = '10s';
SET statement_timeout = '12s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS anrufstart_marker_leitung_idx ON anrufstart_marker (leitung);
CREATE INDEX CONCURRENTLY IF NOT EXISTS anrufstart_marker_nummern_idx ON anrufstart_marker (nummern_hash, versucht_at DESC);
