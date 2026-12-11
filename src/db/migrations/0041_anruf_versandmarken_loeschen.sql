SET LOCAL lock_timeout = '500ms';
SET LOCAL statement_timeout = '30s';

ALTER TABLE call DROP COLUMN IF EXISTS summary_sms_sent_at;
ALTER TABLE call DROP COLUMN IF EXISTS summary_mail_sent_at;
ALTER TABLE call DROP COLUMN IF EXISTS not_placed_mail_sent_at;
