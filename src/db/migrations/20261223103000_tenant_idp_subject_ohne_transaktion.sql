SET lock_timeout = '10s';
SET statement_timeout = '12s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS tenant_idp_subject_idx ON tenant (idp_subject);
