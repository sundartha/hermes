SET lock_timeout = '10s';
SET statement_timeout = '12s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS provisioning_job_offen_tenant_idx ON provisioning_job (tenant_id) WHERE status = 'queued';
