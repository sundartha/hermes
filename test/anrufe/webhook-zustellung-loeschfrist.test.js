import assert from "node:assert/strict";
import { test } from "node:test";

import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { sitzungenBeschrieben, wartendeAufAblage } from "./wartende-auf-ablage.js";
import { mitInstanzenAufPostgres } from "./zwei-instanzen-postgres.js";
import { warteBis } from "../pg-helpers.js";

const ABLAGE_TABELLE = "webhook_zustellung";
const KURZER_TAKT_MS = "500";
const GESCHEITERTE_TAKTE = 2;
const WARTE_GRENZE_MS = 1_500;
const MAX_WARTENDE = 3;
const ABGELAUFEN_S = 300;
const GRENZE_S = 240;
const ALTER_ANKER = "anker_abgelaufen";
const FRISCHER_ANKER = "anker_vier_minuten";
const LOESCHFEHLER_ZEILE = "[webhook-zustellung] loeschen_fehlgeschlagen";
const GANZE_LOESCHFEHLER_ZEILE = /loeschen_fehlgeschlagen .*\n/;
const GESPEICHERTER_KOERPER = "koerper_der_antwort";
const KOERPER_ABLEGEN_SQL = "UPDATE webhook_zustellung SET koerper = convert_to($1, 'UTF8')";
const LESEN_ERLAUBT_LOESCHEN_GESPERRT_SQL = `LOCK TABLE ${ABLAGE_TABELLE} IN SHARE MODE`;
const ZUGRIFFSFRIST_MS = "1000";
const ENV_KURZER_TAKT = { WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MS: KURZER_TAKT_MS, WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS: ZUGRIFFSFRIST_MS };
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
    const gemeldet = await warteBis(t, { quellen: [sperren] }, async () => {
      const pids = (await wartendeAufAblage(inB)).map(({ pid }) => pid);
      return pids.length > 0 && pids;
    });
    assert.deepEqual(gemeldet, [lesende.processID], `Sitzungen in B: ${await sitzungenBeschrieben(inB)}`);
    assert.deepEqual(await wartendeAufAblage(inA), [], "A sieht die Wartende aus B nicht");
  } finally {
    await sperrende.query("ROLLBACK");
    await gelesen;
  }
});

test("L3: ist die Tabelle gesperrt, endet der Löschlauf an der Zugriffsfrist, die abgelaufene Zeile bleibt, und die Meldung nennt weder ihren Anker noch ihren Körper", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzenAufPostgres(t, { anzahl: 1, env: { WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS: ZUGRIFFSFRIST_MS } }, async ({ instanzen: [a], sql }) => {
    await a.hintergrund.anhalten();
    await sql(ZEILE_ANLEGEN_SQL, [ALTER_ANKER, ABGELAUFEN_S]);
    await sql(KOERPER_ABLEGEN_SQL, [GESPEICHERTER_KOERPER]);
    await sql("BEGIN");
    try {
      await sql(LESEN_ERLAUBT_LOESCHEN_GESPERRT_SQL);
      await assert.rejects(a.hintergrund.starte("webhook-zustellung"), "der Lauf endet erfolglos, statt weiter zu warten");
      await imLog(t, a, () => GANZE_LOESCHFEHLER_ZEILE.test(a.stdout));
    } finally {
      await sql("ROLLBACK");
    }
    assert.deepEqual(await ankerIn(sql), [ALTER_ANKER]);
    for (const inhalt of [ALTER_ANKER, GESPEICHERTER_KOERPER, Buffer.from(GESPEICHERTER_KOERPER).toString("hex")]) {
      assert.ok(!a.stdout.includes(inhalt), `im Log steht ${inhalt}:\n${a.stdout}`);
    }
  });
});

test("L4: scheitert ein Löschlauf an der gesperrten Tabelle, löscht der nächste nach Ende der Sperre die Zeile von 5 min, die von 4 min bleibt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzenAufPostgres(t, { anzahl: 1 }, async ({ instanzen: [a], sql }) => {
    await a.hintergrund.anhalten();
    await sql(ZEILE_ANLEGEN_SQL, [ALTER_ANKER, ABGELAUFEN_S]);
    await sql(ZEILE_ANLEGEN_SQL, [FRISCHER_ANKER, GRENZE_S]);
    await sql("BEGIN");
    try {
      await sql(`LOCK TABLE ${ABLAGE_TABELLE} IN ACCESS EXCLUSIVE MODE`);
      await assert.rejects(a.hintergrund.starte("webhook-zustellung"), "bei gesperrter Tabelle scheitert der Lauf");
    } finally {
      await sql("ROLLBACK");
    }
    assert.deepEqual(await ankerIn(sql), [ALTER_ANKER, FRISCHER_ANKER]);

    await a.hintergrund.starte("webhook-zustellung");
    assert.deepEqual(await ankerIn(sql), [FRISCHER_ANKER]);
  });
});
