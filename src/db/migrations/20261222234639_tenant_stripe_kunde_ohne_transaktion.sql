SET lock_timeout = '10s';
SET statement_timeout = '12s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS tenant_stripe_customer_idx ON tenant (stripe_customer_id);
