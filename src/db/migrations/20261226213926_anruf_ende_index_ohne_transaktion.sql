SET lock_timeout = '10s';
SET statement_timeout = '12s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS call_tenant_ended_at_idx ON call (tenant_id, ended_at COLLATE "C");
