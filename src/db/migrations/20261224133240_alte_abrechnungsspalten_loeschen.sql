SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- squawk-ignore ban-drop-column
ALTER TABLE tenant DROP COLUMN IF EXISTS stripe_activation_pending;
-- squawk-ignore ban-drop-column
ALTER TABLE tenant DROP COLUMN IF EXISTS stripe_billing_hold;
-- squawk-ignore ban-drop-column
ALTER TABLE tenant DROP COLUMN IF EXISTS stripe_billing_hold_due_at;
-- squawk-ignore ban-drop-column
ALTER TABLE tenant DROP COLUMN IF EXISTS stripe_period_credit_revoked;
-- squawk-ignore ban-drop-column
ALTER TABLE tenant DROP COLUMN IF EXISTS workos_delete_pending;
-- squawk-ignore ban-drop-column
ALTER TABLE tenant DROP COLUMN IF EXISTS stripe_number_setup_fee_exempt;
-- squawk-ignore ban-drop-column
ALTER TABLE usage DROP COLUMN IF EXISTS budget_period_key;
-- squawk-ignore ban-drop-column
ALTER TABLE usage DROP COLUMN IF EXISTS budget_period_baseline_cents;
-- squawk-ignore ban-drop-column
ALTER TABLE usage DROP COLUMN IF EXISTS cost_correction_micro_cents_rem;
-- squawk-ignore ban-drop-column
ALTER TABLE usage_event DROP COLUMN IF EXISTS meter_schluessel;
-- squawk-ignore ban-drop-column
ALTER TABLE usage_event DROP COLUMN IF EXISTS meter_vorgemerkt_am;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS estimated_cost_spend_month_key;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS estimated_cost_period_key;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_reserve_at;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_reserve_lease_bis;
-- squawk-ignore ban-drop-column
ALTER TABLE call DROP COLUMN IF EXISTS frist_reserve_versuche;
-- squawk-ignore ban-drop-column
ALTER TABLE number DROP COLUMN IF EXISTS payment_intent_id;
