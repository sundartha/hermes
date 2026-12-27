import assert from "node:assert/strict";
import { test } from "node:test";

import { POSTGRES_VARIABLE, echteDatenbank } from "../gemeinsam/echtes-postgres.js";
import { kriteriumLauf } from "../gemeinsam/kriterium-lauf.mjs";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { sitzungenBeschrieben, wartendeAufAblage } from "./wartende-auf-ablage.js";
import { mitInstanzenAufPostgres } from "./zwei-instanzen-postgres.js";
import { warteBis } from "../pg-helpers.js";

const ABLAGE_TABELLE = "webhook_zustellung";
const KURZER_TAKT_MS = "500";
const GESCHEITERTE_TAKTE = 2;
const WARTE_GRENZE_MS = 1_500;
const MAX_WARTENDE = 3;
const DEUTLICH_VOR_DEM_STANDARDTAKT_MS = 30_000;
const ABGELAUFEN_S = 300;
const GRENZE_S = 240;
const ALTER_ANKER = "anker_abgelaufen";
const FRISCHER_ANKER = "anker_vier_minuten";
const LOESCHFEHLER_ZEILE = "[webhook-zustellung] loeschen_fehlgeschlagen";
const FRIST_CODE = /code=(frist|55P03)$/;
const UNBEKANNTER_CODE = /code=unbekannt$/;
const KRITERIUM_NAME = "L1";
const ENV_KURZER_TAKT = { WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MS: KURZER_TAKT_MS };
const ZEITGRENZE_MS = 120_000;
const ZEILE_ANLEGEN_SQL = `INSERT INTO webhook_zustellung (anker, kennung, angenommen_um)
  VALUES ($1, 'kennung_test', now() - make_interval(secs => $2))`;
const ANKER_SQL = "SELECT anker FROM webhook_zustellung ORDER BY anker";

const ankerIn = async (sql) => (await sql(ANKER_SQL)).rows.map((zeile) => zeile.anker);

const fehlerzeilen = (instanz) => instanz.stdout.split(LOESCHFEHLER_ZEILE).length - 1;

const imLog = (t, instanz, bedingung) =>
  warteBis(t, { quellen: [instanz.ereignisse], kind: instanz.child, ausgabe: () => instanz.stdout }, bedingung);

async function haltSperre(t, sql, instanz) {
  await sql("BEGIN");
  await sql(`LOCK TABLE ${ABLAGE_TABELLE} IN ACCESS EXCLUSIVE MODE`);
  await imLog(t, instanz, () => fehlerzeilen(instanz) >= GESCHEITERTE_TAKTE);
}

async function wartendeAmEnde(t, sql, instanz) {
  await haltSperre(t, sql, instanz);
  return { wartende: await wartendeAufAblage(sql) };
}

test("L1: nach 3 s Sperre wartet keine Sitzung des Löschtakts länger als 1,5 s", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzenAufPostgres(t, { anzahl: 1, env: ENV_KURZER_TAKT }, async ({ instanzen: [a], sql }) => {
    try {
      const { wartende } = await wartendeAmEnde(t, sql, a);
      for (const zeile of wartende) {
        assert.ok(Number(zeile.wartet_ms) <= WARTE_GRENZE_MS, `Sitzung wartet seit ${zeile.wartet_ms} ms`);
      }
    } finally {
      await sql("ROLLBACK");
    }
  });
});

test("L2: nach 3 s Sperre warten höchstens 3 Sitzungen auf die Tabelle", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzenAufPostgres(t, { anzahl: 1, env: ENV_KURZER_TAKT }, async ({ instanzen: [a], sql }) => {
    try {
      const { wartende } = await wartendeAmEnde(t, sql, a);
      assert.ok(wartende.length <= MAX_WARTENDE, `${wartende.length} Sitzungen warten`);
    } finally {
      await sql("ROLLBACK");
    }
  });
});

const sqlAuf = (verbindung) => (text) => verbindung.query(text);

async function mitAblage(datenbank) {
  const verbindung = await datenbank.verbinden();
  await verbindung.query(`CREATE TABLE ${ABLAGE_TABELLE} (anker text)`);
  return verbindung;
}

test("Kontrolle zu L1 und L2: Wartet in Datenbank B eine Sitzung auf die Ablage, meldet wartendeAufAblage in B genau diese und in Datenbank A keine", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbankA = await echteDatenbank(t);
  if (!datenbankA) return;
  const datenbankB = await echteDatenbank(t);
  const inA = sqlAuf(await mitAblage(datenbankA));
  const sperrende = await mitAblage(datenbankB);
  const lesende = await datenbankB.verbinden();
  const inB = sqlAuf(await datenbankB.verbinden());
  const sperren = await sperrAenderungen(t, datenbankB.adresse);
  await sperrende.query("BEGIN");
  await sperrende.query(`LOCK TABLE ${ABLAGE_TABELLE} IN ACCESS EXCLUSIVE MODE`);
  const gelesen = lesende.query(`SELECT * FROM ${ABLAGE_TABELLE}`);
  try {
    await warteBis(t, { quellen: [sperren] }, async () => (await sperren.lesen()).sitzungen.some(({ pid, wartet }) => pid === lesende.processID && wartet));
    const gemeldet = (await wartendeAufAblage(inB)).map(({ pid }) => pid);
    assert.deepEqual(gemeldet, [lesende.processID], `Sitzungen in B: ${await sitzungenBeschrieben(inB)}`);
    assert.deepEqual(await wartendeAufAblage(inA), [], "A sieht die Wartende aus B nicht");
  } finally {
    await sperrende.query("ROLLBACK");
    await gelesen;
  }
});

test("L3: bei gesperrter Tabelle bricht die Zugriffsfrist das Löschen ab, im Log steht loeschen_fehlgeschlagen mit ihrem Code, nie mit code=unbekannt, ohne Anker oder Körper", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzenAufPostgres(t, { anzahl: 1, env: ENV_KURZER_TAKT }, async ({ instanzen: [a], sql }) => {
    await sql("BEGIN");
    try {
      await sql(`LOCK TABLE ${ABLAGE_TABELLE} IN ACCESS EXCLUSIVE MODE`);
      const log = await imLog(t, a, () => a.stdout.includes(LOESCHFEHLER_ZEILE) && a.stdout);
      const zeilen = log.split("\n").filter((text) => text.includes(LOESCHFEHLER_ZEILE));
      assert.ok(zeilen.some((zeile) => FRIST_CODE.test(zeile)), `Frist-Code fehlt:\n${log}`);
      for (const zeile of zeilen) {
        assert.match(zeile, /code=\w+$/, `unerwartete Zeile: ${zeile}`);
        assert.doesNotMatch(zeile, UNBEKANNTER_CODE, `unbekannter Code: ${zeile}`);
      }
    } finally {
      await sql("ROLLBACK");
    }
  });
});

test("L4: nach Ende der Sperre löscht der verkürzte Takt die Zeile von 5 min, die von 4 min bleibt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzenAufPostgres(t, { anzahl: 1, env: ENV_KURZER_TAKT, aenderungen: true }, async ({ instanzen: [a], sql, aenderungen }) => {
    await haltSperre(t, sql, a);
    await sql("ROLLBACK");
    await sql(ZEILE_ANLEGEN_SQL, [ALTER_ANKER, ABGELAUFEN_S]);
    await sql(ZEILE_ANLEGEN_SQL, [FRISCHER_ANKER, GRENZE_S]);
    const beginn = Date.now();
    const uebrig = await warteBis(t, { quellen: [aenderungen] }, async () => {
      const anker = await ankerIn(sql);
      return !anker.includes(ALTER_ANKER) && anker;
    });
    assert.deepEqual(uebrig, [FRISCHER_ANKER]);
    assert.ok(Date.now() - beginn < DEUTLICH_VOR_DEM_STANDARDTAKT_MS, "gelöscht hat nicht der verkürzte Takt, sondern der Standardtakt von 60 s");
  });
});

test("L5: unter CI und ohne Postgres-Adresse schlägt der Löschfrist-Abnahmetest fehl, statt zu überspringen", () => {
  const umgebung = { ...process.env, CI: "true" };
  delete umgebung[POSTGRES_VARIABLE];
  delete umgebung.NODE_TEST_CONTEXT;
  const lauf = kriteriumLauf("test/anrufe/webhook-zustellung-loeschfrist.test.js", `${KRITERIUM_NAME}:`, umgebung);
  assert.notEqual(lauf.status, 0, `der Lauf darf nicht grün sein:\n${lauf.stdout}`);
  assert.match(lauf.stdout + lauf.stderr, new RegExp(`${POSTGRES_VARIABLE} fehlt unter CI|braucht ${POSTGRES_VARIABLE}`));
});
