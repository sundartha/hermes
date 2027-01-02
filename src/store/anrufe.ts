import { z } from "zod";

import {
  type GespeicherterAnruf,
  USAGE_EVENT_KIND,
  AUSWERTUNG,
  KOSTENPROFIL,
  MENGE_SQL,
  beendetMsAus,
  ersterAbrufMs,
} from "../begriffe/eingang.ts";
import {
  MS_PER_MINUTE,
  MS_PER_SECOND,
  jetztMs,
} from "../utils/eingang.ts";
import { type Ende, endCallRecordMitGrund } from "./anruf-ende.ts";
import type { Anrufbestand, Feldaenderung } from "./anruf-felder.ts";

const BEINE = z.object({ call_control_id: z.string().nullable(), el_call_control_id: z.string().nullable() });

interface Auftrag {
  callId: string;
  sql: string;
  aendern: (bestand: Anrufbestand, callId: string) => Feldaenderung;
  werte: (call: GespeicherterAnruf) => unknown[];
  uebernehmen: (call: GespeicherterAnruf, zeile: unknown) => GespeicherterAnruf;
}

interface Geschrieben {
  call: GespeicherterAnruf | null;
  geschrieben: boolean;
}

interface Abhaengigkeiten {
  schreibeAnruf: (auftrag: Auftrag) => Promise<Geschrieben>;
  nurVomErsten: (ergebnis: Geschrieben) => GespeicherterAnruf | null;
  ergebnisWartezeitMs: number;
}

interface Kontext {
  abgehoben: string | null;
}

interface EndeMitAuflegen extends Ende {
  auflegenAusser?: string[] | null;
}

type Endeschritt = (kontext: Kontext, callId: string, ende: EndeMitAuflegen) => Promise<GespeicherterAnruf | null>;

const EREIGNIS_SPALTEN = `id, tenant_id, call_id, number_id, kind, quantity, cost_cents, cost_micro_cents, occurred_at, stripe_meter_sent`;
const ENDE_SQL = `WITH beendet AS (
  UPDATE call SET status = $3, ended_at = $4, failure_reason = COALESCE(failure_reason, $5), answered_at = COALESCE(answered_at, $6),
  auswertung = CASE WHEN el_fallback_at IS NULL
    AND ((elevenlabs_conversation_id <> '' AND (cost_profile = '${KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI}'
        OR (cost_profile = '${KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI}' AND COALESCE(answered_at, $6) IS NOT NULL)))
      OR (cost_profile = '${KOSTENPROFIL.TELNYX_OUTBOUND_EL_WAEHLT}' AND COALESCE(answered_at, $6) IS NOT NULL)) THEN '${AUSWERTUNG.OFFEN}' END,
  consults = CASE WHEN jsonb_typeof(consults) = 'array' THEN COALESCE((SELECT jsonb_agg(
      CASE WHEN eintrag.value->>'status' = 'open' THEN eintrag.value || jsonb_build_object('status', 'expired') ELSE eintrag.value END
      ORDER BY eintrag.ordinality)
    FROM jsonb_array_elements(consults) WITH ORDINALITY AS eintrag(value, ordinality)), consults) ELSE consults END
  WHERE tenant_id = $1 AND id = $2 AND status = 'active' RETURNING id, tenant_id, answered_at, ended_at, call_control_id, el_call_control_id, twilio_sid, provider, auswertung, elevenlabs_conversation_id, minutenfaktor),
ergebnis AS (INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um)
  SELECT id, 'abfrage', tenant_id, CASE WHEN elevenlabs_conversation_id <> '' THEN $10::timestamptz ELSE $11::timestamptz END FROM beendet WHERE auswertung = '${AUSWERTUNG.OFFEN}'
  ON CONFLICT (call_id, art) DO UPDATE SET faellig_um = EXCLUDED.faellig_um, lease_bis = NULL, versuche = 0, instanz = NULL),
auflegen AS (INSERT INTO leitung_auflegen (leitung, weg, provider, call_id, tenant_id, faellig_um)
  SELECT offen.leitung, offen.weg, provider, id, tenant_id, now() FROM beendet CROSS JOIN LATERAL (VALUES
    (call_control_id, 'callControl'), (el_call_control_id, 'callControl'),
    (CASE WHEN COALESCE(call_control_id, el_call_control_id) IS NULL THEN twilio_sid END, 'texml')) AS offen(leitung, weg)
  WHERE offen.leitung <> '' AND offen.leitung <> ALL($9::text[])
  ON CONFLICT (leitung) DO NOTHING),
minuten AS (SELECT id, tenant_id, answered_at, ${MENGE_SQL("$8")} AS menge FROM beendet),
buchung AS (INSERT INTO usage_event (${EREIGNIS_SPALTEN})
  SELECT 'ue_voice_' || id, tenant_id, id, NULL, $7::text, menge, 0, NULL, answered_at, false FROM minuten WHERE menge > 0
  ON CONFLICT (id) DO NOTHING RETURNING ${EREIGNIS_SPALTEN})
SELECT beendet.id AS anruf_id, beendet.call_control_id, beendet.el_call_control_id, buchung.id, buchung.tenant_id, buchung.call_id, buchung.number_id, buchung.kind, buchung.quantity,
  buchung.cost_cents, buchung.cost_micro_cents, buchung.occurred_at, buchung.stripe_meter_sent
FROM beendet LEFT JOIN buchung ON true`;
const ENDE_WERTE = (
  call: GespeicherterAnruf,
  { kontext, ende, ergebnisWartezeitMs }: { kontext: Kontext; ende: EndeMitAuflegen; ergebnisWartezeitMs: number },
): unknown[] => [
  call.status,
  call.endedAt,
  call.failureReason ?? null,
  kontext.abgehoben ?? call.answeredAt ?? null,
  USAGE_EVENT_KIND.VOICE_MINUTE,
  MS_PER_MINUTE / MS_PER_SECOND,
  ende.auflegenAusser ?? null,
  new Date(ersterAbrufMs({ beendetMs: beendetMsAus(call.endedAt ?? ""), wartezeitMs: ergebnisWartezeitMs })).toISOString(),
  new Date(jetztMs() + ergebnisWartezeitMs).toISOString(),
];

function mitBeinen(call: GespeicherterAnruf, zeile: unknown): GespeicherterAnruf {
  const beine = BEINE.parse(zeile);
  return {
    ...call,
    callControlId: beine.call_control_id ?? call.callControlId,
    elCallControlId: beine.el_call_control_id ?? call.elCallControlId,
  };
}

export function macheAnrufendeSql({ schreibeAnruf, nurVomErsten, ergebnisWartezeitMs }: Abhaengigkeiten): {
  beende: Endeschritt;
  beendeEinmal: Endeschritt;
} {
  const schreibeEnde = (...[kontext, callId, ende]: Parameters<Endeschritt>): Promise<Geschrieben> =>
    schreibeAnruf({
      callId,
      sql: ENDE_SQL,
      aendern: (bestand, id) => endCallRecordMitGrund(bestand, id, ende),
      werte: (call) => ENDE_WERTE(call, { kontext, ende, ergebnisWartezeitMs }),
      uebernehmen: mitBeinen,
    });
  return {
    beende: async (...args) => (await schreibeEnde(...args)).call,
    beendeEinmal: async (...args) => nurVomErsten(await schreibeEnde(...args)),
  };
}
