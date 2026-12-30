SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Wann Hermes gezählt hat, dass zu diesem Anruf der ElevenLabs-Betrag fehlt. NULL: noch nicht gezählt.
ALTER TABLE call ADD COLUMN IF NOT EXISTS elevenlabs_kosten_fehlen_gemeldet_am TIMESTAMPTZ;

-- Für einen nicht angenommenen Anruf nennt ElevenLabs keinen Betrag, er ist ohne ihn vollständig.
CREATE OR REPLACE VIEW anruf_kosten_gesamt WITH (security_invoker = true) AS
SELECT c.id AS call_id, c.tenant_id, k.elevenlabs_mikro_usd, k.elevenlabs_geprueft_am,
    NULLIF(k.telnyx_minuten, 0) AS telnyx_minuten, t.mikro_usd AS telnyx_mikro_usd, k.gesammelt_am,
    ki.mikro_usd AS ki_mikro_usd,
    (COALESCE(k.elevenlabs_mikro_usd, 0) + COALESCE(t.mikro_usd, 0) + ki.mikro_usd + s.mikro_usd)::bigint AS gesamt_mikro_usd,
    s.mikro_usd AS suche_mikro_usd,
    NULLIF(k.telnyx_mikro_usd, 0) AS telnyx_gerechnet_mikro_usd,
    (c.status <> 'active' AND t.vollstaendig
      AND (c.elevenlabs_conversation_id IS NULL OR c.answered_at IS NULL OR k.call_id IS NOT NULL)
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
