import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { poolAufPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { neuePglite } from "../pglite-helfer.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";

const BOOTSTRAP_MANDANT = "owner";
const FREMDER_MANDANT = "fremd-a";
const ZWEITER_FREMDER_MANDANT = "fremd-b";
const BEGRUESSUNG_OHNE_HINWEIS = "Hallo, hier ist der Assistent.";
const EIGENER_ZUGANG = "owner-zugang-start-und-flush";
const MANDANT_SETZEN = /set_config\('app\.current_tenant'/;
const MANDANT_NUR_FUER_DIE_TRANSAKTION = /set_config\('app\.current_tenant', \$1, true\)/;
const SCHREIBANWEISUNG = /^\s*(INSERT|UPDATE|DELETE)\b/i;

function aufzeichnen(db, protokoll) {
  return {
    query: async (text, params) => {
      protokoll.push({ text, params });
      return db.query(text, params);
    },
    exec: async (text) => {
      protokoll.push({ text, params: undefined });
      return db.exec(text);
    },
  };
}

async function mitAttrappenPool(db, aufgabe) {
  const echterPool = pg.Pool;
  Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
  process.env.OWNER_IDP_SUBJECT = EIGENER_ZUGANG;
  const pools = poolAufPglite(db);
  try {
    const speicher = await aufgabe();
    assert.equal(pools.length, 1);
    return speicher;
  } finally {
    pg.Pool = echterPool;
  }
}

async function fremdeMandantenAnlegen(db) {
  await db.query("UPDATE tenant SET kyc_level = NULL, idp_subject = NULL WHERE id = $1", [
    BOOTSTRAP_MANDANT,
  ]);
  for (const mandant of [FREMDER_MANDANT, ZWEITER_FREMDER_MANDANT]) {
    await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [mandant]);
    await db.query(
      `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
       VALUES ($1, 'Hermes', $2, false, false, false, false, false)`,
      [mandant, BEGRUESSUNG_OHNE_HINWEIS],
    );
  }
}

async function startMitFremdenMandanten() {
  const db = await neuePglite();
  await mitAttrappenPool(db, () => import("../../src/store.js?schema-anlegen").then(oeffneSpeicherAn));
  await fremdeMandantenAnlegen(db);
  const protokoll = [];
  await mitAttrappenPool(
    aufzeichnen(db, protokoll),
    () => import("../../src/store.js?aufgezeichneter-start").then(oeffneSpeicherAn),
  );
  const startAnweisungen = protokoll.length;
  const { rows } = await db.query("SELECT coalesce(current_setting('app.current_tenant', true), '') AS mandant");
  return { protokoll, startAnweisungen, mandantNachStart: rows[0].mandant };
}

let gestartet;
function startOhnePostgres() {
  gestartet ??= startMitFremdenMandanten();
  return gestartet;
}

const mandantenAnweisungen = (anweisungen) =>
  anweisungen
    .filter((eintrag) => MANDANT_SETZEN.test(eintrag.text))
    .map((eintrag) => eintrag.params[0]);

test("[NIE2] der Start arbeitet nur für den Bootstrap-Mandanten und lässt danach keinen Mandanten an der Verbindung", async () => {
  const { protokoll, startAnweisungen, mandantNachStart } = await startOhnePostgres();
  const mandanten = mandantenAnweisungen(protokoll.slice(0, startAnweisungen));
  assert.deepEqual([...new Set(mandanten)], [BOOTSTRAP_MANDANT]);
  assert.equal(mandantNachStart, "");
});

test("[NIE3] beim Start trägt keine Schreibanweisung des Nachziehens von Zugang und KYC die Kennung eines fremden Mandanten", async () => {
  const { protokoll, startAnweisungen } = await startOhnePostgres();
  const mandantenSchreibungen = protokoll
    .slice(0, startAnweisungen)
    .filter(
      (eintrag) =>
        SCHREIBANWEISUNG.test(eintrag.text) &&
        /\btenant\b/i.test(eintrag.text) &&
        !/\bsettings\b/i.test(eintrag.text),
    );
  assert.ok(mandantenSchreibungen.some((eintrag) => eintrag.params?.[0] === BOOTSTRAP_MANDANT));
  assert.deepEqual(
    mandantenSchreibungen.filter((eintrag) =>
      [FREMDER_MANDANT, ZWEITER_FREMDER_MANDANT].includes(eintrag.params?.[0]),
    ),
    [],
  );
});

test("[NIE4] beim Start steht vor jedem Schreiben in settings der Mandant gesetzt, dessen Einstellungen geschrieben werden, und die Begrüßung fremder Mandanten ohne KI-Hinweis wird nicht überschrieben", async () => {
  const { protokoll, startAnweisungen } = await startOhnePostgres();
  let gesetzt = null;
  const geschrieben = [];
  for (const eintrag of protokoll.slice(0, startAnweisungen)) {
    if (MANDANT_SETZEN.test(eintrag.text)) gesetzt = eintrag.params[0];
    else if (SCHREIBANWEISUNG.test(eintrag.text) && /\bsettings\b/i.test(eintrag.text)) {
      assert.equal(gesetzt, eintrag.params[0]);
      geschrieben.push(eintrag.params[0]);
    }
  }
  assert.deepEqual(
    geschrieben.filter((mandant) => [FREMDER_MANDANT, ZWEITER_FREMDER_MANDANT].includes(mandant)),
    [],
  );
});

test("[NIE1] beim Start wird der Mandant nur innerhalb einer Transaktion und nur für sie gesetzt", async () => {
  const { protokoll, startAnweisungen } = await startOhnePostgres();
  let inTransaktion = false;
  const fuerDieSitzung = [];
  for (const { text } of protokoll.slice(0, startAnweisungen)) {
    if (/^\s*BEGIN\b/i.test(text)) inTransaktion = true;
    else if (/^\s*(COMMIT|ROLLBACK)\b/i.test(text)) inTransaktion = false;
    else if (MANDANT_SETZEN.test(text) && !(inTransaktion && MANDANT_NUR_FUER_DIE_TRANSAKTION.test(text))) fuerDieSitzung.push(text);
  }
  assert.deepEqual(fuerDieSitzung, []);
});

test("[NIE5] beim Start steht vor dem Aufbau die Anhebung der Startfrist auf fünf Minuten und als letzte Anweisung die Rückgabe auf dreißig Sekunden", async () => {
  const STARTFRIST_MS = 300_000;
  const ABFRAGEFRIST_MS = 30_000;
  const SITZUNGSFRIST = /set_config\('statement_timeout', \$1, false\)/;
  const { protokoll, startAnweisungen } = await startOhnePostgres();
  const start = protokoll.slice(0, startAnweisungen);
  const anhebung = start.findIndex((eintrag) => SITZUNGSFRIST.test(eintrag.text));
  assert.notEqual(anhebung, -1);
  assert.deepEqual(start[anhebung].params, [String(STARTFRIST_MS)]);
  const ersterMandant = start.findIndex((eintrag) => MANDANT_SETZEN.test(eintrag.text));
  assert.ok(anhebung < ersterMandant);
  const letzte = start.at(-1);
  assert.match(letzte.text, SITZUNGSFRIST);
  assert.deepEqual(letzte.params, [String(ABFRAGEFRIST_MS)]);
});
