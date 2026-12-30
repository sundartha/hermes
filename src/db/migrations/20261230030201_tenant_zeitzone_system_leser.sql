SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

GRANT SELECT (timezone) ON tenant TO hermes_system_leser;
