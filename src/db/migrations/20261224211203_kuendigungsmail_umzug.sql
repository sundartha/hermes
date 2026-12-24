SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Eine Kündigungsbestätigung, die der alte Weg (Merker am Mandanten) noch nicht verschickt hat, geht jetzt über die Ausgangsliste.
-- Stand ist der Eingang in Sekunden wie bei neuen Kündigungen, damit dieselbe Stripe-Meldung keine zweite Zeile anlegt.
INSERT INTO kundenmail
  (anlass, tenant_id, abo_kennung, sprache, plan_slug, vertragsschluss_at, angelegt_at, freigegeben_at, zustellung_ab, daten,
   thema, stand, folge)
SELECT 'kuendigung', alt.id, alt.stripe_subscription_id,
  CASE WHEN alt.cancellation_mail_language = 'de' THEN 'de' ELSE 'en' END,
  alt.stripe_plan_slug, alt.eingang, now(), now(), now(),
  jsonb_build_object(
    'eingang', to_jsonb(alt.eingang),
    'endetAm', to_jsonb(to_timestamp(COALESCE(alt.stripe_endet_am, alt.stripe_current_period_end)))
  ),
  'kuendigung', floor(extract(epoch FROM alt.eingang))::bigint::text, 0
FROM (
  SELECT tenant.*, COALESCE(NULLIF(cancellation_mail_received_at, '')::timestamptz, now()) AS eingang FROM tenant
) alt
WHERE alt.cancellation_mail_pending IS TRUE
  AND alt.stripe_subscription_id IS NOT NULL
  AND (alt.stripe_cancel_at_period_end IS TRUE OR alt.stripe_endet_am IS NOT NULL)
  AND alt.abo_zustand IS DISTINCT FROM 'beendet'
ON CONFLICT (anlass, abo_kennung) DO NOTHING;

UPDATE tenant SET cancellation_mail_pending = false WHERE cancellation_mail_pending IS TRUE;
