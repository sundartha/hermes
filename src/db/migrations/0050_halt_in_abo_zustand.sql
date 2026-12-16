SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

UPDATE tenant SET abo_zustand = 'zahlung_offen' WHERE abo_zustand IS NULL AND COALESCE(stripe_billing_hold, '') <> '';
