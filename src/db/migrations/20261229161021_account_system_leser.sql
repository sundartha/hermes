SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

GRANT SELECT (tenant_id, created_at) ON account TO hermes_system_leser;
