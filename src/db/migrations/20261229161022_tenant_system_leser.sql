SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

GRANT SELECT (status, abo_zustand, stripe_plan_slug, stripe_subscription_id) ON tenant TO hermes_system_leser;
