import * as ops from "./state-ops.js";
import {
  USAGE_EVENT_KIND,
  nurTelefonmenue,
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
  angehalteneZeit,
  fehlerText,
  jetztDatum,
  jetztMs,
  loescheWecker,
  stelleWecker,
} from "../utils/eingang.ts";
import { ergebnisWartezeitMs } from "../config.ts";
import { imMandanten } from "./fristen-sql.js";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { faelligeInPortionen, jeKundeMitFaelligem } from "./kunde-mit-faelligem.ts";
import { einfuegen as aktionspunktEinfuegen, neuerAktionspunkt } from "./posteingang-sql.ts";

export const ZAEHLEN_SQL = `SELECT count(*)::int AS anzahl FROM call
  WHERE tenant_id = $1 AND direction = 'outbound' AND started_at >= $2 COLLATE "C"
    AND ($3::text IS NULL OR requested_by = $3) AND ($4::text IS NULL OR to_e164 = $4)`;

const TRANSKRIPT_ANHAENGEN_SQL = `INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1,$2,$3,$4,$5)`;
const TRANSKRIPT_LOESCHEN_SQL = `DELETE FROM transcript_segment WHERE tenant_id = $1 AND call_id = $2 RETURNING role, text`;
const TRANSKRIPT_GESCHLOSSEN_SQL = `UPDATE call SET menu_only = COALESCE(menu_only, $3::boolean),
  transcript_closed_at = COALESCE(transcript_closed_at, $4) WHERE tenant_id = $1 AND id = $2`;

const TRANSKRIPT_STAND_SQL = `SELECT transcript_closed_at IS NOT NULL AS closed FROM call WHERE tenant_id = $1 AND id = $2`;

const ZUSAMMENFASSUNG_SQL = `UPDATE call SET summary = $3, result = $4::jsonb, inbox_entry_at = COALESCE(inbox_entry_at, $5),
  auswertung = CASE WHEN auswertung = '${AUSWERTUNG.OFFEN}' THEN '${AUSWERTUNG.FERTIG}' ELSE auswertung END
  WHERE tenant_id = $1 AND id = $2 AND transcript_closed_at IS NULL RETURNING auswertung`;
const beanspruchenSql = (frei) => `UPDATE anruf_frist f SET faellig_um = $3::timestamptz, lease_bis = $3::timestamptz, versuche = 0 FROM call c
  WHERE c.tenant_id = $1 AND c.id = $2 AND c.auswertung = '${AUSWERTUNG.OFFEN}'
    AND f.call_id = c.id AND f.art = 'abfrage' AND ${frei}
  RETURNING c.transcript_closed_at IS NOT NULL AS geschlossen, c.summary_attempts`;
const ERGEBNIS_BEANSPRUCHEN_SQL = beanspruchenSql("f.faellig_um <= COALESCE($4::timestamptz, now())");
const ERGEBNIS_FUER_MELDUNG_BEANSPRUCHEN_SQL = beanspruchenSql(
  "c.summary_attempts = 0 AND (f.lease_bis IS NULL OR f.lease_bis <= COALESCE($4::timestamptz, now()))",
);
const ERGEBNIS_VERSCHIEBEN_SQL = `UPDATE anruf_frist SET faellig_um = $3::timestamptz, lease_bis = NULL WHERE tenant_id = $1 AND call_id = $2 AND art = 'abfrage'`;
const ERGEBNIS_SCHLIESSEN_SQL = `UPDATE call SET auswertung = CASE WHEN summary IS NULL THEN $3 ELSE '${AUSWERTUNG.FERTIG}' END
  WHERE tenant_id = $1 AND id = $2 AND auswertung = '${AUSWERTUNG.OFFEN}' RETURNING auswertung`;
const ERGEBNIS_FRIST_LOESCHEN_SQL = `DELETE FROM anruf_frist WHERE tenant_id = $1 AND call_id = $2 AND art = 'abfrage'`;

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
const ENDE_WERTE = (call, kontext, args) => [call.status, call.endedAt, call.failureReason ?? null, kontext.abgehoben ?? call.answeredAt ?? null, USAGE_EVENT_KIND.VOICE_MINUTE, MS_PER_MINUTE / MS_PER_SECOND, args.at(-1)?.auflegenAusser ?? null, new Date(ersterAbrufMs({ beendetMs: beendetMsAus(call.endedAt), wartezeitMs: ergebnisWartezeitMs })).toISOString(), new Date(jetztMs() + ergebnisWartezeitMs).toISOString()];
const grundDerOptionen = (args) => args.at(-1)?.grund;

const ZAEHLER = {
  noSpeech: {
    sql: `UPDATE call SET no_speech_streak = no_speech_streak + 1 WHERE tenant_id = $1 AND id = $2 RETURNING no_speech_streak AS wert`,
  },
};
const STILLE_ZURUECK_SQL = `UPDATE call SET no_speech_streak = 0 WHERE tenant_id = $1 AND id = $2`;
const ABFRAGE_SQL = `UPDATE call SET consult_polled_at_ms = $3 WHERE tenant_id = $1 AND id = $2`;

const LEBENSLAUF = {
  answered: {
    sql: `UPDATE call SET answered_at = $3 WHERE tenant_id = $1 AND id = $2 AND answered_at IS NULL`,
    werte: (call) => [call.answeredAt],
    aendern: ops.markAnswered,
  },
  unklarerGrund: {
    sql: `UPDATE call SET answered_unclear_reason = $3 WHERE tenant_id = $1 AND id = $2 AND answered_unclear_reason IS NULL`,
    werte: (call) => [call.answeredUnclearReason],
    aendern: ops.recordAnsweredUnclearReason,
  },
  endeStandard: {
    sql: ENDE_SQL,
    bucht: true,
    werte: ENDE_WERTE,
    aendern: ops.endCallRecord,
    mitGrund: true,
  },
  endeEinmal: {
    sql: ENDE_SQL,
    bucht: true,
    werte: ENDE_WERTE,
    aendern: ops.endCallRecordMitGrund,
  },
  ende: {
    sql: ENDE_SQL,
    bucht: true,
    werte: ENDE_WERTE,
    aendern: ops.setCallEndedAt,
  },
  endeMitGrund: {
    sql: ENDE_SQL,
    bucht: true,
    werte: ENDE_WERTE,
    aendern: ops.setCallEndedAt,
    argumente: ([status, { endedAt }]) => [status, endedAt],
    mitGrund: true,
  },
};

const EINMAL_MARKE = (spalte, feld, aendern) => ({
  sql: `UPDATE call SET ${spalte} = $3 WHERE tenant_id = $1 AND id = $2 AND ${spalte} IS NULL`,
  werte: (call) => [call[feld]],
  aendern,
});

const FELDER = {
  abgerechnet: EINMAL_MARKE("billed_at", "billedAt", ops.markBilled),
  posteingang: EINMAL_MARKE("inbox_entry_at", "inboxEntryAt", ops.markInboxEntry),
  webhookAnker: {
    sql: `UPDATE call SET webhook_anchors = $3 WHERE tenant_id = $1 AND id = $2`,
    werte: (call) => [call.webhookAnchors.length ? JSON.stringify(call.webhookAnchors) : null],
    aendern: ops.recordWebhookAnchors,
  },
  bruecke: EINMAL_MARKE("bridged_at", "bridgedAt", ops.recordBridgedAt),
  detektorZaehlung: {
    sql: `UPDATE call SET el_detector_counts = $3 WHERE tenant_id = $1 AND id = $2 AND el_detector_counts IS NULL RETURNING id`,
    werte: (call) => [JSON.stringify(call.elDetectorCounts)],
    aendern: ops.recordElDetectorCounts,
  },
};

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

const ZEILE_VORHANDEN_SQL = `SELECT 1 FROM call WHERE tenant_id = $1 AND id = $2`;

function grundSetzen(ergebnis, grund) {
  const { call, changed } = ergebnis;
  if (changed && grund && !call.failureReason) call.failureReason = grund;
}

async function rechne({ callId, lese, art, args, zeitpunkt }) {
  const gelesen = await lese(callId);
  if (!gelesen) return null;
  const bestand = { calls: [structuredClone(gelesen)], zeitpunkt };
  const ergebnis = art.aendern(bestand, callId, ...(art.argumente ? art.argumente(args) : args));
  if (art.mitGrund) grundSetzen(ergebnis, grundDerOptionen(args));
  return ergebnis;
}

const mitBeinen = (call, zeile) => ({
  ...call,
  callControlId: zeile.call_control_id ?? call.callControlId,
  elCallControlId: zeile.el_call_control_id ?? call.elCallControlId,
});

async function zeileSchreiben(client, { sql, werte, bucht, call, callId }) {
  const { rows } = await client.query(sql, [call.tenantId, callId, ...werte]);
  if (rows.length > 0) return { geschrieben: true, vorhanden: true, call: bucht ? mitBeinen(call, rows[0]) : call };
  const zeile = await client.query(ZEILE_VORHANDEN_SQL, [call.tenantId, callId]);
  return { geschrieben: false, vorhanden: zeile.rows.length > 0, call };
}

const nurVomErsten = ({ call, geschrieben }) => (geschrieben ? call : null);

async function transkriptSchliessenIn(client, call, { vollstaendig = true } = {}) {
  const geloescht = (await client.query(TRANSKRIPT_LOESCHEN_SQL, [call.tenantId, call.id])).rows;
  const nurMenue = vollstaendig && geloescht.length > 0 ? nurTelefonmenue(geloescht) : null;
  await client.query(TRANSKRIPT_GESCHLOSSEN_SQL, [call.tenantId, call.id, nurMenue, new Date(jetztMs()).toISOString()]);
}

const TRANSKRIPT_FAELLIG_SQL = `SELECT DISTINCT call.id, call.tenant_id FROM transcript_segment s
  JOIN call ON call.id = s.call_id AND call.tenant_id = s.tenant_id
  WHERE call.transcript_closed_at IS NOT NULL OR (call.status <> 'active' AND call.ended_at IS NOT NULL
    AND anruf_frist_lesbar(call.ended_at, '-infinity') <= $3::timestamptz - interval '24 hours')`;
const VERSUCHE_JE_ANRUF = 3;
const VERSUCH_ABSTAND = `CASE WHEN summary_attempts >= 2 THEN interval '30 minutes' ELSE interval '5 minutes' END`;
const VERSUCH_FREI_AB = `COALESCE(summary_attempt_at + ${VERSUCH_ABSTAND}, '-infinity'::timestamptz)`;
const VERSUCH_BELEGEN_SQL = `WITH belegt AS (UPDATE call SET summary_attempt_at = $3::timestamptz, summary_attempts = summary_attempts + 1
  WHERE tenant_id = $1 AND id = $2 AND transcript_closed_at IS NULL AND summary_attempts < ${VERSUCHE_JE_ANRUF}
  AND ${VERSUCH_FREI_AB} <= $3::timestamptz RETURNING id, summary_attempts, auswertung),
naechster AS (UPDATE anruf_frist f SET faellig_um = $3::timestamptz + ${VERSUCH_ABSTAND}, lease_bis = NULL
  FROM belegt WHERE f.call_id = belegt.id AND f.art = 'abfrage' AND belegt.auswertung = '${AUSWERTUNG.OFFEN}')
SELECT id FROM belegt`;
const VERSUCH_VERBRAUCHT_SQL = `SELECT summary_attempts >= ${VERSUCHE_JE_ANRUF} AS verbraucht FROM call WHERE tenant_id = $1 AND id = $2 AND transcript_closed_at IS NULL`;
const TRANSKRIPT_LOG = "[transkript] loeschen fehlgeschlagen call=";

const TRANSKRIPT_WARTE_MELDUNG_S = 5;
const TRANSKRIPT_WARTE_MELDUNG_MS = TRANSKRIPT_WARTE_MELDUNG_S * MS_PER_SECOND;

async function transkriptLoeschenEinzeln(client, { tenantId, id }) {
  const wartet = stelleWecker(() => console.warn(`[transkript] loeschen wartet auf eine Sperre seit ${TRANSKRIPT_WARTE_MELDUNG_S}s call=${id}`), TRANSKRIPT_WARTE_MELDUNG_MS);
  try {
    await imMandantenArbeit(client, { tenantId }, () => transkriptSchliessenIn(client, { tenantId, id }));
    return true;
  } catch (err) {
    console.error(`${TRANSKRIPT_LOG}${id}:`, fehlerText(err));
    return false;
  } finally {
    loescheWecker(wartet);
  }
}

async function transkriptPortionLoeschen(schreiber, anrufe) {
  let geloescht = 0;
  for (const { id, tenant_id: tenantId } of anrufe) {
    try {
      if (await schreiber.withClient((client) => transkriptLoeschenEinzeln(client, { tenantId, id }))) geloescht += 1;
    } catch (err) {
      console.error(`${TRANSKRIPT_LOG}${id}:`, fehlerText(err));
      return { geloescht, verbunden: false };
    }
  }
  return { geloescht, verbunden: true };
}

async function faelligeTranskripteLoeschen({ runner, schreiber }) {
  const summe = { geloescht: 0, ueberfaellig: 0 };
  try {
    for await (const anrufe of faelligeInPortionen(runner, TRANSKRIPT_FAELLIG_SQL, [new Date(jetztMs()).toISOString()])) {
      const { geloescht, verbunden } = await transkriptPortionLoeschen(schreiber, anrufe);
      summe.geloescht += geloescht;
      summe.ueberfaellig += anrufe.length - geloescht;
      if (!verbunden) break;
    }
  } catch (err) {
    console.error("[transkript] lesen fehlgeschlagen:", fehlerText(err));
    summe.ueberfaellig += 1;
  }
  if (summe.geloescht > 0) console.log(`[transkript] geschlossen: ${summe.geloescht} Anrufe`);
  return summe;
}

async function transkriptStand(client, call) {
  const { rows } = await imMandantenArbeit(client, { tenantId: call.tenantId }, () => client.query(TRANSKRIPT_STAND_SQL, [call.tenantId, call.id]));
  return Boolean(rows[0]?.closed);
}

function zusammenfassungVersuch({ schreibeMitVerbindung, anhaengen }) {
  return {
    zusammenfassungBelegen: (callId) =>
      schreibeMitVerbindung(callId, async (client) => {
        const call = await anhaengen(callId, client);
        if (!call) return false;
        const { rows } = await imMandantenArbeit(client, { tenantId: call.tenantId }, () =>
          client.query(VERSUCH_BELEGEN_SQL, [call.tenantId, callId, new Date(jetztMs()).toISOString()]),
        );
        return rows.length > 0;
      }),
    zusammenfassungVerbraucht: (callId) =>
      schreibeMitVerbindung(callId, async (client) => {
        const call = await anhaengen(callId, client);
        if (!call) return false;
        const { rows } = await imMandantenArbeit(client, { tenantId: call.tenantId }, () => client.query(VERSUCH_VERBRAUCHT_SQL, [call.tenantId, callId]));
        return rows[0]?.verbraucht === true;
      }),
  };
}

const SCHON_ABGESCHLOSSEN = new Error("Transkript schon geschlossen");

function ergebnisSchritte({ schreibeMitVerbindung, anhaengen }) {
  const amAnruf = ({ id, tenantId }, arbeit) => schreibeMitVerbindung(id, (client) => imMandantenArbeit(client, { tenantId }, () => arbeit(client)));
  const beanspruche = (sql) => (call, bis) =>
    amAnruf(call, async (client) => {
      const { rows } = await client.query(sql, [call.tenantId, call.id, bis, angehalteneZeit()]);
      if (rows.length === 0) return null;
      const versuche = Number(rows[0].summary_attempts);
      return { gespraechGesichert: versuche > 0, auswertbar: !rows[0].geschlossen && versuche < VERSUCHE_JE_ANRUF };
    });
  return {
    zusammenfassungAbschliessen: (callId, { summary, result, actionItems, imPosteingang }) =>
      schreibeMitVerbindung(callId, async (client) => {
        const call = await anhaengen(callId, client);
        if (!call) return false;
        return imMandantenArbeit(client, { tenantId: call.tenantId }, async () => {
          for (const text of actionItems) await aktionspunktEinfuegen(client, { callId, tenantId: call.tenantId }, neuerAktionspunkt(callId, { text, type: "todo" }));
          const { rows } = await client.query(ZUSAMMENFASSUNG_SQL, [call.tenantId, callId, summary, result, imPosteingang ? jetztDatum().toISOString() : null]);
          if (rows.length === 0) throw SCHON_ABGESCHLOSSEN;
          if (rows[0].auswertung) await client.query(ERGEBNIS_FRIST_LOESCHEN_SQL, [call.tenantId, callId]);
          await transkriptSchliessenIn(client, call);
          return true;
        }).catch((fehler) => {
          if (fehler === SCHON_ABGESCHLOSSEN) return false;
          throw fehler;
        });
      }),
    ergebnisBeanspruchen: beanspruche(ERGEBNIS_BEANSPRUCHEN_SQL),
    ergebnisFuerMeldungBeanspruchen: beanspruche(ERGEBNIS_FUER_MELDUNG_BEANSPRUCHEN_SQL),
    ergebnisVerschieben: (call, faelligAt) => amAnruf(call, (client) => client.query(ERGEBNIS_VERSCHIEBEN_SQL, [call.tenantId, call.id, faelligAt])),
    ergebnisSchliessen: (call, auswertung) =>
      amAnruf(call, async (client) => {
        const { rows } = await client.query(ERGEBNIS_SCHLIESSEN_SQL, [call.tenantId, call.id, auswertung]);
        if (rows.length === 0) return;
        await transkriptSchliessenIn(client, call, { vollstaendig: rows[0].auswertung === AUSWERTUNG.FERTIG });
        await client.query(ERGEBNIS_FRIST_LOESCHEN_SQL, [call.tenantId, call.id]);
      }),
  };
}

export function macheAnrufeSql({ runner, schreiber, schreibeJeAnruf, schreibeMitVerbindung, lese, anhaengen, zeileFehlt, merke }) {
  const schreibeOhneMerken = (tabelle, art, zeitpunkt) => async (kontext, callId, ...args) => {
    const { sql, werte } = tabelle[art];
    const ergebnis = await rechne({ callId, lese, art: tabelle[art], args, zeitpunkt });
    if (!ergebnis) return { call: null, geschrieben: false };
    const { call, changed } = ergebnis;
    if (!changed) return { call, geschrieben: false };
    const auftrag = { sql, werte: werte(call, kontext, args), bucht: tabelle[art].bucht, call, callId };
    const { vorhanden, ...ergebnisDerZeile } = await runner.withClient((client) =>
      imMandantenArbeit(client, { tenantId: call.tenantId }, (verbindung) => zeileSchreiben(verbindung, auftrag)),
    );
    if (!vorhanden) zeileFehlt(callId);
    return ergebnisDerZeile;
  };
  const schreibe = (tabelle, art) => (kontext, callId, ...args) => {
    const zeitpunkt = jetztDatum().toISOString();
    const lauf = schreibeJeAnruf(callId, () => schreibeOhneMerken(tabelle, art, zeitpunkt)(kontext, callId, ...args));
    merke(callId, lauf);
    return lauf;
  };
  const schreibart = (tabelle, art) => async (...args) => (await schreibe(tabelle, art)(...args)).call;
  const ohneKontext = (tabelle, art) => (callId, ...args) => schreibart(tabelle, art)(undefined, callId, ...args);
  const lebenslauf = (art) => schreibart(LEBENSLAUF, art);
  const feld = (art) => ohneKontext(FELDER, art);

  return {
    markBilled: feld("abgerechnet"),
    markInboxEntry: feld("posteingang"),
    recordWebhookAnchors: feld("webhookAnker"),
    recordElDetectorCounts: async (...args) => nurVomErsten(await schreibe(FELDER, "detektorZaehlung")(undefined, ...args)),
    recordBridgedAt: feld("bruecke"),
    ...macheZaehlerSql({ runner, schreibeJeAnruf, lese }),
    markAnswered: ohneKontext(LEBENSLAUF, "answered"),
    recordAnsweredUnclearReason: ohneKontext(LEBENSLAUF, "unklarerGrund"),
    endCallRecord: lebenslauf("endeStandard"),
    beendeAnrufEinmal: async (...args) => nurVomErsten(await schreibe(LEBENSLAUF, "endeEinmal")(...args)),
    setCallEndedAt: lebenslauf("ende"),
    beendeAnrufMitGrund: lebenslauf("endeMitGrund"),
    transkriptAnhaengen: (callId, { role, text }) => {
      const zeitpunkt = jetztDatum().toISOString();
      return schreibeJeAnruf(callId, async () => {
        const call = await lese(callId);
        if (!call) return undefined;
        const zeile = { id: callId, transcript: [] };
        ops.addTranscript({ calls: [zeile], zeitpunkt }, callId, role, text);
        const [segment] = zeile.transcript;
        await runner.withClient((client) =>
          imMandantenArbeit(client, { tenantId: call.tenantId }, () =>
            client.query(TRANSKRIPT_ANHAENGEN_SQL, [callId, call.tenantId, segment.role, segment.text, segment.at]),
          ),
        );
        return segment;
      });
    },
    transkriptSchliessen: (callId) =>
      schreibeMitVerbindung(callId, async (client) => {
        const call = await anhaengen(callId, client);
        if (!call) return;
        await imMandantenArbeit(client, { tenantId: call.tenantId }, () => transkriptSchliessenIn(client, call));
      }),
    transkriptGeschlossen: (callId) =>
      schreibeMitVerbindung(callId, async (client) => Boolean(await anhaengen(callId, client).then((call) => call && transkriptStand(client, call)))),
    ...ergebnisSchritte({ schreibeMitVerbindung, anhaengen }),
    ...zusammenfassungVersuch({ schreibeMitVerbindung, anhaengen }),
    mandantLoeschen: (tenantId) =>
      runner.withClient((client) =>
        imMandantenArbeit(client, { tenantId }, async (verbindung) => {
          const zaehlung = (await verbindung.query(MANDANT_LOESCHEN_SQL, [tenantId])).rows[0];
          Object.assign(zaehlung, await mandantPostfachLoeschen(verbindung, tenantId));
          return zaehlung;
        }),
      ),
    transkripteAufraeumen: () => faelligeTranskripteLoeschen({ runner, schreiber }),
    aufbewahren: (fristen) => abgelaufenesAufraeumen({ runner, schreiber }, fristen),
    zaehleAusgehend: async (sinceIso, { tenantId, requestedBy = null, to = null }) => {
      if (!tenantId) throw new Error("countOutboundCallsSince: tenantId ist Pflicht");
      const rows = await runner.withClient((client) => imMandanten(client, tenantId, [ZAEHLEN_SQL, [tenantId, sinceIso, requestedBy, to]]));
      return rows[0].anzahl;
    },
  };
}

function macheZaehlerSql({ runner, schreibeJeAnruf, lese }) {
  const zeileAendern = (tenantId, sql, werte) =>
    runner.withClient((client) => imMandantenArbeit(client, { tenantId }, () => client.query(sql, werte)));
  const amAnruf = (callId, arbeit) =>
    schreibeJeAnruf(callId, async () => {
      const call = await lese(callId);
      return call ? arbeit(call) : null;
    });
  const zaehler = (art) => async (callId) => {
    const { sql } = ZAEHLER[art];
    const zeilen = await amAnruf(callId, async (call) => (await zeileAendern(call.tenantId, sql, [call.tenantId, callId])).rows);
    return zeilen?.length ? Number(zeilen[0].wert) : 0;
  };
  return {
    countNoSpeechTurn: zaehler("noSpeech"),
    clearNoSpeechStreak: async (callId) => {
      await amAnruf(callId, (call) => zeileAendern(call.tenantId, STILLE_ZURUECK_SQL, [call.tenantId, callId]));
    },
    noteConsultPoll: async (callId, nowMs = jetztMs()) => {
      await amAnruf(callId, (call) => zeileAendern(call.tenantId, ABFRAGE_SQL, [call.tenantId, callId, nowMs]));
    },
  };
}
