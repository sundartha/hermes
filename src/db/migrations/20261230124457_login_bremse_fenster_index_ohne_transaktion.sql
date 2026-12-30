SET lock_timeout = '10s';
SET statement_timeout = '12s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS login_bremse_fenster_beginn_idx ON login_bremse (fenster_ms, beginn_ms);
