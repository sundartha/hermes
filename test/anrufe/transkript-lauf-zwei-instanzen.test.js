import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { exporteAbJetzt, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { starteHermesAufEchtemPostgres } from "./hermes-mit-postgres.js";
import {
  GESPRAECH,
  MINUTENTAKT_AUF_SIGNAL,
  MINUTE_MS,
  STAND_SQL,
  STUNDE_MS,
  beendetOhneSchliessen,
  starteMinutenlauf,
  ueberfaelligIn,
} from "./transkript-lauf-hilfen.js";

const ZEITGRENZE_MS = 180_000;
const UEBER_24_STUNDEN_MS = 24 * STUNDE_MS + MINUTE_MS;
const ANRUFE = ["call_8555_zwei_a", "call_8555_zwei_b", "call_8555_zwei_c"];
const WARTENDE_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`;
const FEHLERZEILE = /^.*(transkript|transcript).*(fehl|error|failed).*$/gim;

const fehlerzeilen = ({ srv }) => Array.from(srv.stdout.matchAll(FEHLERZEILE), ([zeile]) => zeile);

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function instanz(t, adresse) {
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const srv = await starteHermesAufEchtemPostgres(adresse, {
    METRIKEN_OTLP_URL: empfaenger.url,
    METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
    METRIKEN_INTERVALL_MS: "50",
    ...MINUTENTAKT_AUF_SIGNAL,
  });
  t.after(() => srv.stop());
  return { srv, empfaenger };
}

async function ueberfaelligNachLauf(t, { empfaenger }) {
  const danachErfasste = exporteAbJetzt(empfaenger);
  const export_ = await warteBis(t, { quellen: [empfaenger.ereignisse] }, () =>
    danachErfasste().findLast((eintrag) => ueberfaelligIn(eintrag) !== null),
  );
  return ueberfaelligIn(export_);
}

test("K3.5: laufen zwei Instanzen den Transkript-Lauf gleichzeitig, sind alle faelligen Transkripte geloescht, ohne Fehler und ohne dass eine Instanz etwas als ueberfaellig zaehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const erste = await instanz(t, db.adresse);
  const zweite = await instanz(t, db.adresse);
  await mitVerbindungenBeendetVorDemLoeschenDerDatenbank(adminAdresse(db.adresse), (verwaltung, sperre) =>
    beideInstanzenLaufen(t, { erste, zweite, verwaltung, sperre }));
});

async function mitVerbindungenBeendetVorDemLoeschenDerDatenbank(adresse, koerper) {
  const verwaltung = new pg.Client({ connectionString: adresse });
  await verwaltung.connect();
  const sperre = new pg.Client({ connectionString: adresse });
  try {
    await sperre.connect();
    await koerper(verwaltung, sperre);
  } finally {
    await sperre.end();
    await verwaltung.end();
  }
}

async function beideInstanzenLaufen(t, { erste, zweite, verwaltung, sperre }) {
  const sql = (text, werte) => verwaltung.query(text, werte);

  for (const callId of ANRUFE) await beendetOhneSchliessen(sql, { callId, tenantId: BOOTSTRAP_TENANT_ID, endeVorMs: UEBER_24_STUNDEN_MS });
  for (const callId of ANRUFE) assert.equal((await sql(STAND_SQL, [callId])).rows[0].zeilen, GESPRAECH.length, `Voraussetzung: ${callId} hat sein Transkript`);

  await sperre.query("BEGIN; LOCK TABLE transcript_segment IN SHARE MODE");
  try {
    starteMinutenlauf(erste.srv);
    starteMinutenlauf(zweite.srv);
    const wartende = async () => (await sql(WARTENDE_SQL)).rows[0].anzahl;
    await warteBis(t, { quellen: [erste.srv.ereignisse, zweite.srv.ereignisse] }, async () => (await wartende()) >= 2);
  } finally {
    await sperre.query("COMMIT");
  }

  const allesGeloescht = async () => {
    for (const callId of ANRUFE) {
      const stand = (await sql(STAND_SQL, [callId])).rows[0];
      if (stand.zeilen !== 0 || stand.transcript_closed_at === null) return false;
    }
    return true;
  };
  await warteBis(t, { quellen: [erste.srv.ereignisse, zweite.srv.ereignisse] }, allesGeloescht);

  assert.equal(await ueberfaelligNachLauf(t, erste), 0, "die erste Instanz zaehlt kein Transkript als ueberfaellig");
  assert.equal(await ueberfaelligNachLauf(t, zweite), 0, "die zweite Instanz zaehlt kein Transkript als ueberfaellig");
  assert.deepEqual(fehlerzeilen(erste), [], "die erste Instanz meldet keinen Fehler beim Transkript");
  assert.deepEqual(fehlerzeilen(zweite), [], "die zweite Instanz meldet keinen Fehler beim Transkript");
}
