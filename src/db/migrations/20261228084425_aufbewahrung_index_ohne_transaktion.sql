SET lock_timeout = '10s';
SET statement_timeout = '12s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS action_item_created_at_idx ON action_item (created_at COLLATE "C");
CREATE INDEX CONCURRENTLY IF NOT EXISTS notification_at_idx ON notification (at COLLATE "C");
CREATE INDEX CONCURRENTLY IF NOT EXISTS call_beleg_ended_at_idx ON call (ended_at COLLATE "C") WHERE result ? 'evidence';
