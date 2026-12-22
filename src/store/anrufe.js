import * as ops from "./state-ops.js";
import { USAGE_EVENT_KIND } from "../begriffe/abrechnung.ts";
import { zeileZuNutzungsereignis } from "./nutzungsereignis-sql.ts";
import { MS_PER_DAY, MS_PER_MINUTE, MS_PER_SECOND } from "../utils/timer.ts";
import { jetztMs } from "../utils/zeitquelle.ts";

const KONTEXT_SQL = `SELECT set_config('app.current_tenant', $1, false)`;
export const ZAEHLEN_SQL = `SELECT count(*)::int AS anzahl FROM call
  WHERE tenant_id = $1 AND direction = 'outbound' AND started_at >= $2 COLLATE "C"
    AND ($3::text IS NULL OR requested_by = $3) AND ($4::text IS NULL OR to_e164 = $4)`;

const GEDAECHTNIS_SQL = `SELECT started_at AS "startedAt", result FROM call
  WHERE tenant_id = $1 AND direction = 'outbound' AND to_e164 = $2 ORDER BY seq DESC`;
const GEDAECHTNIS_FEHLER = "[pg] gedaechtnis lesen fehlgeschlagen:";

const TRANSKRIPT_ANHAENGEN_SQL = `INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1,$2,$3,$4,$5)`;
const TRANSKRIPT_LOESCHEN_SQL = `DELETE FROM transcript_segment WHERE tenant_id = $1 AND call_id = $2`;

const MANDANT_LOESCHEN_SQL = `WITH segmente AS (SELECT count(*)::int AS anzahl FROM transcript_segment WHERE tenant_id = $1),
  weg AS (DELETE FROM call WHERE tenant_id = $1 RETURNING id)
  SELECT (SELECT count(*)::int FROM weg) AS calls, (SELECT anzahl FROM segmente) AS "transcriptSegments"`;

const MANDANT_AKTIONSPUNKTE_SQL = `WITH weg AS (DELETE FROM action_item WHERE tenant_id = $1 RETURNING id) SELECT count(*)::int AS anzahl FROM weg`;

const MANDANTEN_SQL = `SELECT id FROM tenant`;
const ANZAHL = (cte) => `WITH weg AS (${cte}) SELECT count(*)::int AS anzahl FROM weg`;
const MANDANT_MELDUNGEN_SQL = ANZAHL(`DELETE FROM notification WHERE tenant_id = $1 RETURNING id`);
const ABGELAUFEN = `ended_at IS NOT NULL AND ended_at < $2 COLLATE "C"`;
const AUFBEWAHREN_ANRUFE_SQL = `DELETE FROM call WHERE tenant_id = $1 AND status <> 'active' AND ${ABGELAUFEN} RETURNING id`;
const AUFBEWAHREN_DIAGNOSE_SQL = `WITH weg AS (DELETE FROM transcript_segment WHERE tenant_id = $1 AND call_id IN
  (SELECT id FROM call WHERE tenant_id = $1 AND diagnostic = true AND ${ABGELAUFEN}) RETURNING call_id)
  SELECT count(DISTINCT call_id)::int AS anzahl FROM weg`;
const AUFBEWAHREN_BELEGE_SQL = ANZAHL(
  `UPDATE call SET result = result - 'evidence' WHERE tenant_id = $1 AND ${ABGELAUFEN} AND result ? 'evidence' RETURNING id`,
);
const AUFBEWAHREN_AKTIONSPUNKTE_SQL = ANZAHL(
  `DELETE FROM action_item WHERE tenant_id = $1 AND done = true AND created_at < $2 COLLATE "C" RETURNING id`,
);
const AUFBEWAHREN_MELDUNGEN_SQL = ANZAHL(`DELETE FROM notification WHERE tenant_id = $1 AND at < $2 COLLATE "C" RETURNING id`);
const GRENZE = (tage) => new Date(jetztMs() - Math.max(tage, 0) * MS_PER_DAY).toISOString();

const EREIGNIS_SPALTEN = `id, tenant_id, call_id, number_id, kind, quantity, cost_cents, cost_micro_cents, occurred_at, stripe_meter_sent`;
const MENGE_SQL = (teiler) => `CASE
    WHEN answered_at IS NOT NULL AND ended_at IS NOT NULL
      AND answered_at ~ '[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$' AND ended_at ~ '[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
      AND pg_input_is_valid(answered_at, 'timestamptz') AND pg_input_is_valid(ended_at, 'timestamptz')
    THEN CEIL(EXTRACT(EPOCH FROM (date_trunc('milliseconds', ended_at::timestamptz) - date_trunc('milliseconds', answered_at::timestamptz))) / ${teiler}::numeric)
    ELSE 0 END`;
const ENDE_SQL = `WITH beendet AS (
  UPDATE call SET status = $3, ended_at = $4, failure_reason = COALESCE(failure_reason, $5), answered_at = COALESCE(answered_at, $6),
  consults = CASE WHEN jsonb_typeof(consults) = 'array' THEN COALESCE((SELECT jsonb_agg(
      CASE WHEN eintrag.value->>'status' = 'open' THEN eintrag.value || jsonb_build_object('status', 'expired') ELSE eintrag.value END
      ORDER BY eintrag.ordinality)
    FROM jsonb_array_elements(consults) WITH ORDINALITY AS eintrag(value, ordinality)), consults) ELSE consults END
  WHERE tenant_id = $1 AND id = $2 AND status = 'active' RETURNING id, tenant_id, answered_at, ended_at),
minuten AS (SELECT id, tenant_id, answered_at, ${MENGE_SQL("$8")} AS menge FROM beendet),
buchung AS (INSERT INTO usage_event (${EREIGNIS_SPALTEN})
  SELECT 'ue_voice_' || id, tenant_id, id, NULL, $7::text, menge, 0, NULL, answered_at, false FROM minuten WHERE menge > 0
  ON CONFLICT (id) DO NOTHING RETURNING ${EREIGNIS_SPALTEN})
SELECT beendet.id AS anruf_id, buchung.id, buchung.tenant_id, buchung.call_id, buchung.number_id, buchung.kind, buchung.quantity,
  buchung.cost_cents, buchung.cost_micro_cents, buchung.occurred_at, buchung.stripe_meter_sent
FROM beendet LEFT JOIN buchung ON true`;
export const ENDE_NACHTRAG_SQL = `WITH minuten AS (SELECT id, tenant_id, answered_at, ${MENGE_SQL("$4")} AS menge
  FROM call WHERE tenant_id = $1 AND id = $2 AND status <> 'active')
INSERT INTO usage_event (${EREIGNIS_SPALTEN})
SELECT 'ue_voice_' || id, tenant_id, id, NULL, $3::text, menge, 0, NULL, answered_at, false FROM minuten WHERE menge > 0
ON CONFLICT (id) DO NOTHING RETURNING ${EREIGNIS_SPALTEN}`;
export const ENDE_NACHTRAG_WERTE = (call) => [call.tenantId, call.id, USAGE_EVENT_KIND.VOICE_MINUTE, MS_PER_MINUTE / MS_PER_SECOND];
async function ohneFrist(client, arbeit, verwerfen) {
  await client.query("BEGIN");
  try {
    const ergebnis = await arbeit(client);
    await client.query("COMMIT");
    return ergebnis;
  } catch (fehler) {
    await client.query("ROLLBACK").catch((rueckFehler) => verwerfen?.(rueckFehler));
    throw fehler;
  }
}
const GEBUCHT_FEHLER = "[pg] gebuchte Minute in den Spiegel uebernehmen fehlgeschlagen:";
const ENDE_WERTE = (call, kontext) => [call.status, call.endedAt, call.failureReason ?? null, kontext?.abgehoben ?? null, USAGE_EVENT_KIND.VOICE_MINUTE, MS_PER_MINUTE / MS_PER_SECOND];
const grundDerOptionen = (args) => args.at(-1)?.grund;

const ZAEHLER = {
  noSpeech: {
    sql: `UPDATE call SET no_speech_streak = no_speech_streak + 1 WHERE tenant_id = $1 AND id = $2 RETURNING no_speech_streak AS wert`,
  },
  lookups: {
    sql: `UPDATE call SET lookups = lookups + 1 WHERE tenant_id = $1 AND id = $2 RETURNING lookups AS wert`,
  },
};
const STILLE_ZURUECK_SQL = `UPDATE call SET no_speech_streak = 0 WHERE tenant_id = $1 AND id = $2`;
const ABFRAGE_SQL = `UPDATE call SET consult_polled_at_ms = $3 WHERE tenant_id = $1 AND id = $2`;
const ABFRAGE_FEHLER = "[pg] Rueckfrage-Abfrage notieren fehlgeschlagen:";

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
    sql: `UPDATE call SET el_detector_counts = $3 WHERE tenant_id = $1 AND id = $2 AND el_detector_counts IS NULL`,
    werte: (call) => [JSON.stringify(call.elDetectorCounts)],
    aendern: ops.recordElDetectorCounts,
  },
};

async function mandantPostfachLoeschen(verbindung, tenantId) {
  const { rows: aktionspunkte } = await verbindung.query(MANDANT_AKTIONSPUNKTE_SQL, [tenantId]);
  const { rows: meldungen } = await verbindung.query(MANDANT_MELDUNGEN_SQL, [tenantId]);
  return { actionItems: aktionspunkte[0].anzahl, notifications: meldungen[0].anzahl };
}

async function aufbewahrenJeMandant(client, { retentionDays, diagnosticRetentionDays, evidenceRetentionDays }) {
  const summe = { calls: 0, actionItems: 0, notifications: 0, diagnosticTranscripts: 0, resultEvidence: 0, kennungen: [] };
  const grenzen = [GRENZE(retentionDays), GRENZE(diagnosticRetentionDays), GRENZE(evidenceRetentionDays)];
  const { rows: mandanten } = await client.query(MANDANTEN_SQL);
  for (const { id } of mandanten) {
    await client.query(KONTEXT_SQL, [id]);
    const zaehle = async (sql, grenze) => {
      const { rows } = await client.query(sql, [id, grenze]);
      return rows[0].anzahl;
    };
    if (retentionDays > 0) summe.actionItems += await zaehle(AUFBEWAHREN_AKTIONSPUNKTE_SQL, grenzen[0]);
    if (retentionDays > 0) {
      const { rows } = await client.query(AUFBEWAHREN_ANRUFE_SQL, [id, grenzen[0]]);
      summe.calls += rows.length;
      summe.kennungen.push(...rows.map((zeile) => zeile.id));
    }
    if (retentionDays > 0) summe.notifications += await zaehle(AUFBEWAHREN_MELDUNGEN_SQL, grenzen[0]);
    summe.diagnosticTranscripts += await zaehle(AUFBEWAHREN_DIAGNOSE_SQL, grenzen[1]);
    summe.resultEvidence += await zaehle(AUFBEWAHREN_BELEGE_SQL, grenzen[2]);
  }
  return summe;
}

const ZEILE_VORHANDEN_SQL = `SELECT 1 FROM call WHERE tenant_id = $1 AND id = $2`;

function grundSetzen(ergebnis, grund) {
  const { call, changed } = ergebnis;
  if (changed && grund && !call.failureReason) call.failureReason = grund;
}

async function rechne({ callId, lese, art, args }) {
  const gelesen = await lese(callId);
  if (!gelesen) return null;
  const bestand = { calls: [structuredClone(gelesen)] };
  const ergebnis = art.aendern(bestand, callId, ...(art.argumente ? art.argumente(args) : args));
  if (art.mitGrund) grundSetzen(ergebnis, grundDerOptionen(args));
  return ergebnis;
}

export function uebernehmeGebuchtes(gebucht, zeile) {
  try {
    gebucht(zeileZuNutzungsereignis(zeile));
  } catch (err) {
    console.error(GEBUCHT_FEHLER, err.message);
  }
}

export function macheAnrufeSql({ runner, einreihen, lese, anhaengen, zeileFehlt, merke, gebucht }) {
  const schreibeOhneMerken = (tabelle, art) => async (kontext, callId, ...args) => {
    const { sql, werte } = tabelle[art];
    const ergebnis = await rechne({ callId, lese, art: tabelle[art], args });
    if (!ergebnis) return { call: null, geschrieben: false };
    const { call, changed } = ergebnis;
    if (!changed) return { call, geschrieben: false };
    const schreibeZeile = async (client) => {
      const { rows } = await client.query(sql, [call.tenantId, callId, ...werte(call, kontext)]);
      if (rows.length > 0) return { geschrieben: true, vorhanden: true, ereignis: tabelle[art].bucht && rows[0].kind ? rows[0] : null };
      const zeile = await client.query(ZEILE_VORHANDEN_SQL, [call.tenantId, callId]);
      return { geschrieben: false, vorhanden: zeile.rows.length > 0 };
    };
    const mitKontext = (arbeit) =>
      einreihen(async (client) => {
        await client.query(KONTEXT_SQL, [call.tenantId]);
        return arbeit(client);
      });
    const { geschrieben, vorhanden, ereignis } = tabelle[art].bucht
      ? await mitKontext((client) => ohneFrist(client, schreibeZeile))
      : await mitKontext(schreibeZeile);
    if (!vorhanden) zeileFehlt(callId);
    if (ereignis) uebernehmeGebuchtes(gebucht, ereignis);
    return { call, geschrieben };
  };
  const schreibe = (tabelle, art) => (kontext, callId, ...args) => {
    const lauf = schreibeOhneMerken(tabelle, art)(kontext, callId, ...args);
    merke(callId, lauf);
    return lauf;
  };
  const schreibart = (tabelle, art) => async (...args) => (await schreibe(tabelle, art)(...args)).call;
  const lebenslauf = (art) => schreibart(LEBENSLAUF, art);
  const feld = (art) => schreibart(FELDER, art);

  return {
    markBilled: feld("abgerechnet"),
    markInboxEntry: feld("posteingang"),
    recordWebhookAnchors: feld("webhookAnker"),
    recordElDetectorCounts: feld("detektorZaehlung"),
    recordBridgedAt: feld("bruecke"),
    ...macheZaehlerSql({ einreihen, lese }),
    markAnswered: lebenslauf("answered"),
    recordAnsweredUnclearReason: lebenslauf("unklarerGrund"),
    endCallRecord: lebenslauf("endeStandard"),
    beendeAnrufEinmal: async (...args) => (await schreibe(LEBENSLAUF, "endeEinmal")(...args)).geschrieben,
    setCallEndedAt: lebenslauf("ende"),
    beendeAnrufMitGrund: lebenslauf("endeMitGrund"),
    transkriptAnhaengen: async (state, callId, { role, text }) => {
      const call = await lese(callId);
      if (!call) return undefined;
      const zeile = { id: callId, transcript: [] };
      ops.addTranscript({ calls: [zeile] }, callId, role, text);
      const [segment] = zeile.transcript;
      await einreihen(async (client) => {
        await client.query(KONTEXT_SQL, [call.tenantId]);
        await client.query(TRANSKRIPT_ANHAENGEN_SQL, [callId, call.tenantId, segment.role, segment.text, segment.at]);
      });
      return segment;
    },
    transkriptLoeschen: (_state, callId) =>
      einreihen(async (client) => {
        const call = await anhaengen(callId, client);
        if (!call) return;
        await client.query(KONTEXT_SQL, [call.tenantId]);
        await client.query(TRANSKRIPT_LOESCHEN_SQL, [call.tenantId, callId]);
      }),
    mandantLoeschen: (tenantId) =>
      einreihen(async (client, verwerfen) => {
        await client.query(KONTEXT_SQL, [tenantId]);
        return ohneFrist(client, async (verbindung) => {
          const zaehlung = (await verbindung.query(MANDANT_LOESCHEN_SQL, [tenantId])).rows[0];
          Object.assign(zaehlung, await mandantPostfachLoeschen(verbindung, tenantId));
          return zaehlung;
        }, verwerfen);
      }),
    aufbewahren: (fristen) => einreihen((client) => aufbewahrenJeMandant(client, fristen)),
    gedaechtnis: async (state, tenantId, e164) => {
      if (!ops.callMemoryAllowed(state, tenantId, e164)) return [];
      const gelesen = await runner
        .withClient(async (client) => {
          await client.query(KONTEXT_SQL, [tenantId]);
          return (await client.query(GEDAECHTNIS_SQL, [tenantId, e164])).rows;
        })
        .catch((err) => {
          console.error(GEDAECHTNIS_FEHLER, err.message);
          return [];
        });
      return ops.memoryEntries(gelesen);
    },
    zaehleAusgehend: async (sinceIso, { tenantId, requestedBy = null, to = null }) => {
      if (!tenantId) throw new Error("countOutboundCallsSince: tenantId ist Pflicht");
      return runner.withClient(async (client) => {
        await client.query(KONTEXT_SQL, [tenantId]);
        const { rows } = await client.query(ZAEHLEN_SQL, [tenantId, sinceIso, requestedBy, to]);
        return rows[0].anzahl;
      });
    },
  };
}

function macheZaehlerSql({ einreihen, lese }) {
  const zeileAendern = (tenantId, sql, werte) =>
    einreihen(async (client) => {
      await client.query(KONTEXT_SQL, [tenantId]);
      return client.query(sql, werte);
    });
  const zaehler = (art) => async (state, callId) => {
    const { sql } = ZAEHLER[art];
    const call = await lese(callId);
    if (!call) return 0;
    const { rows } = await zeileAendern(call.tenantId, sql, [call.tenantId, callId]);
    if (rows.length === 0) return 0;
    return Number(rows[0].wert);
  };
  return {
    countNoSpeechTurn: zaehler("noSpeech"),
    countCallLookup: zaehler("lookups"),
    clearNoSpeechStreak: async (state, callId) => {
      const call = await lese(callId);
      if (!call) return;
      await zeileAendern(call.tenantId, STILLE_ZURUECK_SQL, [call.tenantId, callId]);
    },
    noteConsultPoll: async (state, callId, nowMs = jetztMs()) => {
      try {
        const call = await lese(callId);
        if (!call) return;
        await zeileAendern(call.tenantId, ABFRAGE_SQL, [call.tenantId, callId, nowMs]);
      } catch (err) {
        console.error(ABFRAGE_FEHLER, err.message);
      }
    },
  };
}
