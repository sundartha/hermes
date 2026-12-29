SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Beide Spalten halten nur noch früher gerechnete Werte. Der Vorgabewert erlaubt Zeilen ohne sie,
-- die vorige Fassung kann nach einem Zurückrollen weiter schreiben.
ALTER TABLE anruf_kosten ALTER COLUMN telnyx_minuten SET DEFAULT 0;
ALTER TABLE anruf_kosten ALTER COLUMN telnyx_mikro_usd SET DEFAULT 0;

-- Eingehend ist die Leitung zu ElevenLabs nicht am Anruf gespeichert, dort zählt die Zahl der Beträge.
CREATE OR REPLACE VIEW anruf_telnyx_stand WITH (security_invoker = true) AS
SELECT c.id AS call_id, c.tenant_id, t.mikro_usd,
    (t.anzahl >= CASE WHEN c.direction = 'inbound' AND c.elevenlabs_conversation_id IS NOT NULL THEN 2 ELSE 1 END
      AND (c.call_control_id IS NULL OR c.call_control_id = ANY (t.beine))
      AND (c.el_call_control_id IS NULL OR c.el_call_control_id = ANY (t.beine))) AS vollstaendig
FROM call c
CROSS JOIN LATERAL (
  SELECT sum(b.kosten_mikro_usd)::bigint AS mikro_usd, count(*) AS anzahl, array_agg(b.bein) AS beine
  FROM anruf_telnyx_kosten b WHERE b.call_id = c.id AND b.tenant_id = c.tenant_id
) t;

CREATE OR REPLACE VIEW anruf_kosten_gesamt WITH (security_invoker = true) AS
SELECT c.id AS call_id, c.tenant_id, k.elevenlabs_mikro_usd, k.elevenlabs_geprueft_am,
    NULLIF(k.telnyx_minuten, 0) AS telnyx_minuten, t.mikro_usd AS telnyx_mikro_usd, k.gesammelt_am,
    ki.mikro_usd AS ki_mikro_usd,
    (COALESCE(k.elevenlabs_mikro_usd, 0) + COALESCE(t.mikro_usd, 0) + ki.mikro_usd + s.mikro_usd)::bigint AS gesamt_mikro_usd,
    s.mikro_usd AS suche_mikro_usd,
    NULLIF(k.telnyx_mikro_usd, 0) AS telnyx_gerechnet_mikro_usd,
    (c.status <> 'active' AND t.vollstaendig
      AND (c.elevenlabs_conversation_id IS NULL OR k.call_id IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM anruf_ki_offen o WHERE o.call_id = c.id AND o.tenant_id = c.tenant_id)) AS vollstaendig
FROM call c
JOIN anruf_telnyx_stand t ON t.call_id = c.id
LEFT JOIN anruf_kosten k ON k.call_id = c.id AND k.tenant_id = c.tenant_id
CROSS JOIN LATERAL (
  SELECT COALESCE(sum(a.kosten_mikro_usd), 0)::bigint AS mikro_usd
  FROM anruf_ki_kosten a WHERE a.call_id = c.id AND a.tenant_id = c.tenant_id
) ki
CROSS JOIN LATERAL (
  SELECT COALESCE(sum(a.kosten_mikro_usd), 0)::bigint AS mikro_usd
  FROM anruf_suche_kosten a WHERE a.call_id = c.id AND a.tenant_id = c.tenant_id
) s;
