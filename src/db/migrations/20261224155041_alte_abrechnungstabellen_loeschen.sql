SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS tenant_budget;
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS budget_reservierung;
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS cost_cross_check;
