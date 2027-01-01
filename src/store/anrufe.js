import * as ops from "./state-ops.js";
import {
  USAGE_EVENT_KIND,
  AUSWERTUNG,
  KOSTENPROFIL,
  beendetMsAus,
  ersterAbrufMs,
} from "../begriffe/eingang.ts";
import { MENGE_SQL } from "./nutzungsereignis-sql.ts";
import {
  MS_PER_DAY,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  jetztMs,
} from "../utils/eingang.ts";
import { ergebnisWartezeitMs } from "../config.ts";
import { imMandanten } from "./fristen-sql.js";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { jeKundeMitFaelligem } from "./kunde-mit-faelligem.ts";
import { nurVomErsten } from "./anruf-schreiben.ts";

export const ZAEHLEN_SQL = `SELECT count(*)::int AS anzahl FROM call
  WHERE tenant_id = $1 AND direction = 'outbound' AND started_at >= $2 COLLATE "C"
    AND ($3::text IS NULL OR requested_by = $3) AND ($4::text IS NULL OR to_e164 = $4)`;

const MANDANT_LOESCHEN_SQL = `WITH segmente AS (SELECT count(*)::int AS anzahl FROM transcript_segment WHERE tenant_id = $1),
  weg AS (DELETE FROM call WHERE tenant_id = $1 RETURNING id)
  SELECT (SELECT count(*)::int FROM weg) AS calls, (SELECT anzahl FROM segmente) AS "transcriptSegments"`;

const MANDANT_AKTIONSPUNKTE_SQL = `WITH weg AS (DELETE FROM action_item WHERE tenant_id = $1 RETURNING id) SELECT count(*)::int AS anzahl FROM weg`;

const ANZAHL = (cte) => `WITH weg AS (${cte}) SELECT count(*)::int AS anzahl FROM weg`;
const MANDANT_MELDUNGEN_SQL = ANZAHL(`DELETE FROM notification WHERE tenant_id = $1 RETURNING id`);
const ABGELAUFEN = {
  aufgaben: `created_at < $3 COLLATE "C"`,
  anrufe: `status <> 'active' AND ended_at < $3 COLLATE "C"`,
  meldungen: `at < $3 COLLATE "C"`,
  belege: `result ? 'evidence' AND ended_at < $3 COLLATE "C"`,
};
const AUFBEWAHREN = {
  aufgaben: {
    suche: `SELECT id, tenant_id FROM action_item WHERE ${ABGELAUFEN.aufgaben}`,
    schreiben: `DELETE FROM action_item WHERE tenant_id = $1 AND id = ANY($2::text[]) AND ${ABGELAUFEN.aufgaben} RETURNING id`,
  },
  anrufe: {
    suche: `SELECT id, tenant_id FROM call WHERE ${ABGELAUFEN.anrufe}`,
    schreiben: `DELETE FROM call WHERE tenant_id = $1 AND id = ANY($2::text[]) AND ${ABGELAUFEN.anrufe} RETURNING id`,
  },
  meldungen: {
    suche: `SELECT id, tenant_id FROM notification WHERE ${ABGELAUFEN.meldungen}`,
    schreiben: `DELETE FROM notification WHERE tenant_id = $1 AND id = ANY($2::text[]) AND ${ABGELAUFEN.meldungen} RETURNING id`,
  },
  belege: {
    suche: `SELECT id, tenant_id FROM call WHERE ${ABGELAUFEN.belege}`,
    schreiben: `UPDATE call SET result = result - 'evidence' WHERE tenant_id = $1 AND id = ANY($2::text[]) AND ${ABGELAUFEN.belege} RETURNING id`,
  },
};
const GRENZE = (tage) => new Date(jetztMs() - Math.max(tage, 0) * MS_PER_DAY).toISOString();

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
export const ENDE_NACHTRAG_SQL = `WITH minuten AS (SELECT id, tenant_id, answered_at, ${MENGE_SQL("$4")} AS menge
  FROM call WHERE tenant_id = $1 AND id = $2 AND status <> 'active')
INSERT INTO usage_event (${EREIGNIS_SPALTEN})
SELECT 'ue_voice_' || id, tenant_id, id, NULL, $3::text, menge, 0, NULL, answered_at, false FROM minuten WHERE menge > 0
ON CONFLICT (id) DO NOTHING RETURNING ${EREIGNIS_SPALTEN}`;
export const ENDE_NACHTRAG_WERTE = (call) => [call.tenantId, call.id, USAGE_EVENT_KIND.VOICE_MINUTE, MS_PER_MINUTE / MS_PER_SECOND];
const ENDE_WERTE = (call, kontext, ende) => [call.status, call.endedAt, call.failureReason ?? null, kontext.abgehoben ?? call.answeredAt ?? null, USAGE_EVENT_KIND.VOICE_MINUTE, MS_PER_MINUTE / MS_PER_SECOND, ende.auflegenAusser ?? null, new Date(ersterAbrufMs({ beendetMs: beendetMsAus(call.endedAt), wartezeitMs: ergebnisWartezeitMs })).toISOString(), new Date(jetztMs() + ergebnisWartezeitMs).toISOString()];

const mitBeinen = (call, zeile) => ({
  ...call,
  callControlId: zeile.call_control_id ?? call.callControlId,
  elCallControlId: zeile.el_call_control_id ?? call.elCallControlId,
});

export function macheAnrufendeSql(schreibeAnruf) {
  const schreibeEnde = (kontext, callId, ende) =>
    schreibeAnruf({
      callId,
      sql: ENDE_SQL,
      aendern: (bestand, id) => ops.endCallRecordMitGrund(bestand, id, ende),
      werte: (call) => ENDE_WERTE(call, kontext, ende),
      uebernehmen: mitBeinen,
    });
  return {
    beende: async (...args) => (await schreibeEnde(...args)).call,
    beendeEinmal: async (...args) => nurVomErsten(await schreibeEnde(...args)),
  };
}

async function mandantPostfachLoeschen(verbindung, tenantId) {
  const { rows: aktionspunkte } = await verbindung.query(MANDANT_AKTIONSPUNKTE_SQL, [tenantId]);
  const { rows: meldungen } = await verbindung.query(MANDANT_MELDUNGEN_SQL, [tenantId]);
  return { actionItems: aktionspunkte[0].anzahl, notifications: meldungen[0].anzahl };
}

async function abgelaufenesAufraeumen(laeufer, { retentionDays, evidenceRetentionDays }) {
  const fehler = [];
  const raeume = async (art, tage) => {
    const lauf = await jeKundeMitFaelligem(laeufer, { name: `aufbewahrung ${art}`, ...AUFBEWAHREN[art], werte: [GRENZE(tage)] });
    fehler.push(...lauf.fehler);
    return lauf.zeilen.map(({ id }) => id);
  };
  const raeumeNachFrist = async (art) => (retentionDays > 0 ? raeume(art, retentionDays) : []);
  const actionItems = (await raeumeNachFrist("aufgaben")).length;
  const kennungen = await raeumeNachFrist("anrufe");
  const notifications = (await raeumeNachFrist("meldungen")).length;
  const resultEvidence = (await raeume("belege", evidenceRetentionDays)).length;
  return { geloescht: { calls: kennungen.length, actionItems, notifications, resultEvidence }, kennungen, fehler };
}

export function macheAnrufeSql({ runner, schreiber }) {
  return {
    mandantLoeschen: (tenantId) =>
      runner.withClient((client) =>
        imMandantenArbeit(client, { tenantId }, async (verbindung) => {
          const zaehlung = (await verbindung.query(MANDANT_LOESCHEN_SQL, [tenantId])).rows[0];
          Object.assign(zaehlung, await mandantPostfachLoeschen(verbindung, tenantId));
          return zaehlung;
        }),
      ),
    aufbewahren: (fristen) => abgelaufenesAufraeumen({ runner, schreiber }, fristen),
    zaehleAusgehend: async (sinceIso, { tenantId, requestedBy = null, to = null }) => {
      if (!tenantId) throw new Error("countOutboundCallsSince: tenantId ist Pflicht");
      const rows = await runner.withClient((client) => imMandanten(client, tenantId, [ZAEHLEN_SQL, [tenantId, sinceIso, requestedBy, to]]));
      return rows[0].anzahl;
    },
  };
}
