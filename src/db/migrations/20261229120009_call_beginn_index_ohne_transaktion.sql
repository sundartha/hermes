SET lock_timeout = '10s';
SET statement_timeout = '12s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS call_started_at_idx ON call (started_at COLLATE "C");
