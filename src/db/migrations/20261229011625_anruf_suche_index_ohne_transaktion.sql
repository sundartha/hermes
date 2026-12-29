SET lock_timeout = '10s';
SET statement_timeout = '12s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS call_stream_token_idx ON call (stream_token);
CREATE INDEX CONCURRENTLY IF NOT EXISTS call_elevenlabs_conversation_id_idx ON call (elevenlabs_conversation_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS call_aktiv_from_e164_idx ON call (from_e164) WHERE status = 'active';
CREATE INDEX CONCURRENTLY IF NOT EXISTS call_aktiv_to_e164_idx ON call (to_e164) WHERE status = 'active';
