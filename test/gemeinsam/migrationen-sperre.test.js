import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { makePgStore, warteBis } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./postgres-datenbank.js";
import { POOL_GRENZEN } from "../../src/utils/pg-pool.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { sperrAenderungen } from "./sperr-aenderungen.js";
import { nebenherBis, starteHermesAufEchtemPostgres, starteHermesNebenher } from "../anrufe/hermes-mit-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const SPERRE_KLASSE = 72;
const SPERRE_OBJEKT = 1;
const SPERRE_SITZUNG = 2;
const ERSTE_VERSION = 1;
const PORT_ZEILE = /localhost:(\d+)/;
const WARTEMELDUNG = "[migrate] Migrationssperre belegt, warte auf die andere Instanz";
const TOKEN = { HERMES_DEPLOY_TOKEN: "t2a-migrationssperre-deploy-token-mindestens-32" };

const SPERRE_ABFRAGE = `SELECT count(*)::int AS anzahl FROM pg_locks
  WHERE locktype = 'advisory' AND classid = $1 AND objid = $2 AND objsubid = $3 AND granted
  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;

async function sperreGehalten(verbindung) {
  const { rows } = await verbindung.query(SPERRE_ABFRAGE, [
    SPERRE_KLASSE,
    SPERRE_OBJEKT,
    SPERRE_SITZUNG,
  ]);
  return rows[0].anzahl > 0;
}

async function healthzStatus(instanz) {
  const treffer = PORT_ZEILE.exec(instanz.ausgabe());
  const antwort = await abrufMitFrist(`http://localhost:${treffer[1]}/healthz`);
  return antwort.status;
}

test(
  "S9: zwei gleichzeitige Starts antworten beide 200 auf leerer Datenbank, Version 1 steht genau einmal da",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const verbindung = await db.verbinden();

    const gestartet = await Promise.all([
      starteHermesAufEchtemPostgres(db.adresse, TOKEN),
      starteHermesAufEchtemPostgres(db.adresse, TOKEN),
    ]);
    t.after(() => Promise.all(gestartet.map((prozess) => prozess.stop())));

    for (const prozess of gestartet) {
      const antwort = await abrufMitFrist(`${prozess.localUrl}/healthz`);
      assert.equal(antwort.status, HTTP_OK);
    }
    const { rows } = await verbindung.query(
      "SELECT count(*)::int AS anzahl FROM schema_migrations WHERE version = $1",
      [ERSTE_VERSION],
    );
    assert.equal(rows[0].anzahl, 1);
  },
);

test(
  "S10 und S14: hält eine andere Sitzung die Migrationssperre, meldet der Start das binnen 5 s und antwortet nach Freigabe",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const halter = await db.verbinden();
    await halter.query("SELECT pg_advisory_lock($1, $2)", [SPERRE_KLASSE, SPERRE_OBJEKT]);

    const [instanz] = starteHermesNebenher(t, db.adresse, [TOKEN]);
    await nebenherBis(t, { instanzen: [instanz] }, () => instanz.ausgabe().includes(WARTEMELDUNG));
    assert.ok(instanz.ausgabe().includes(WARTEMELDUNG), instanz.ausgabe());
    assert.ok(!PORT_ZEILE.test(instanz.ausgabe()), "wartend darf der Start nicht antworten");

    await halter.query("SELECT pg_advisory_unlock($1, $2)", [SPERRE_KLASSE, SPERRE_OBJEKT]);
    assert.equal(await instanz.bereit, true, instanz.ausgabe());
    await nebenherBis(t, { instanzen: [instanz] }, () => PORT_ZEILE.test(instanz.ausgabe()));
    assert.equal(await healthzStatus(instanz), HTTP_OK);
  },
);

test(
  "S11: während des Laufs hält der Start die Migrationssperre auf Sitzungsebene, nach dem Start nicht mehr",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    await (await starteHermesAufEchtemPostgres(db.adresse, TOKEN)).stop();
    const beobachter = await db.verbinden();
    const bremse = await db.verbinden();
    await bremse.query("BEGIN");
    await bremse.query("LOCK TABLE tenant IN ACCESS EXCLUSIVE MODE");
    const sperren = await sperrAenderungen(t, db.adresse);

    const [instanz] = starteHermesNebenher(t, db.adresse, [TOKEN]);
    await nebenherBis(
      t,
      { instanzen: [instanz], quellen: [sperren] },
      async () => Boolean(await sperren.lesen()) && (await sperreGehalten(beobachter)),
    );
    assert.equal(await sperreGehalten(beobachter), true);
    assert.ok(!PORT_ZEILE.test(instanz.ausgabe()), "der Lauf ist noch nicht fertig");

    await bremse.query("COMMIT");
    assert.equal(await instanz.bereit, true, instanz.ausgabe());
    await nebenherBis(t, { instanzen: [instanz] }, () => PORT_ZEILE.test(instanz.ausgabe()));
    assert.equal(await healthzStatus(instanz), HTTP_OK);
    await bremse.query("SELECT pg_advisory_lock($1, $2)", [SPERRE_KLASSE, SPERRE_OBJEKT]);
    await bremse.query("SELECT pg_advisory_unlock($1, $2)", [SPERRE_KLASSE, SPERRE_OBJEKT]);
    assert.equal(await sperreGehalten(beobachter), false);
  },
);

test(
  "S14 im Prozess: belegte Migrationssperre meldet genau die Wartezeile",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const halter = await db.verbinden();
    await halter.query("SELECT pg_advisory_lock($1, $2)", [SPERRE_KLASSE, SPERRE_OBJEKT]);
    const arbeiter = await db.verbinden();
    const runner = {
      withClient: (fn) =>
        fn({
          query: (sql, werte) => arbeiter.query(sql, werte),
          exec: (sql) => arbeiter.query(sql),
        }),
    };
    const store = makePgStore(runner);
    const ausgaben = new EventEmitter();
    const log = t.mock.method(console, "log", () => queueMicrotask(() => ausgaben.emit("aenderung")));

    const lauf = store.init();
    const gemeldet = () => log.mock.calls.some((aufruf) => aufruf.arguments[0] === WARTEMELDUNG);
    await warteBis(t, { quellen: [ausgaben] }, gemeldet);
    assert.ok(gemeldet());

    await halter.query("SELECT pg_advisory_unlock($1, $2)", [SPERRE_KLASSE, SPERRE_OBJEKT]);
    await lauf;
    const beobachter = await db.verbinden();
    const { rows } = await beobachter.query(
      "SELECT count(*)::int AS anzahl FROM schema_migrations WHERE version = $1",
      [ERSTE_VERSION],
    );
    assert.equal(rows[0].anzahl, 1);
  },
);

test(
  "Kriterium 10: wartet eine Instanz auf die Migrationssperre, baut eine andere Sitzung derweil einen Index mit CONCURRENTLY ohne lock_timeout",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    await (await starteHermesAufEchtemPostgres(db.adresse, TOKEN)).stop();
    const halter = await db.verbinden();
    await halter.query("SELECT pg_advisory_lock($1, $2)", [SPERRE_KLASSE, SPERRE_OBJEKT]);

    const [instanz] = starteHermesNebenher(t, db.adresse, [TOKEN]);
    await nebenherBis(t, { instanzen: [instanz] }, () => instanz.ausgabe().includes(WARTEMELDUNG));
    assert.ok(!PORT_ZEILE.test(instanz.ausgabe()), "wartend darf der Start nicht antworten");

    const indexbau = await db.verbinden();
    await indexbau.query("SET lock_timeout = '5s'");
    await indexbau.query("CREATE INDEX CONCURRENTLY tenant_sperre_probe_idx ON tenant (id)");
    const { rows } = await indexbau.query(
      `SELECT i.indisvalid AS gueltig FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'tenant_sperre_probe_idx'`,
    );
    assert.deepEqual(rows, [{ gueltig: true }]);

    await halter.query("SELECT pg_advisory_unlock($1, $2)", [SPERRE_KLASSE, SPERRE_OBJEKT]);
    assert.equal(await instanz.bereit, true, instanz.ausgabe());
    await nebenherBis(t, { instanzen: [instanz] }, () => PORT_ZEILE.test(instanz.ausgabe()));
    assert.equal(await healthzStatus(instanz), HTTP_OK);
  },
);

const FRISTMELDUNG = /Migrationssperre nach der Startfrist nicht frei geworden/;
const VERSUCHE_NACH_UHRSPRUNG = 2;

function zaehlenderRunner(verbindung) {
  const versuche = { anzahl: 0, quelle: new EventEmitter() };
  const runner = {
    withClient: (fn) =>
      fn({
        query: (sql, werte) => {
          if (sql.includes("pg_try_advisory_lock")) {
            versuche.anzahl += 1;
            queueMicrotask(() => versuche.quelle.emit("aenderung"));
          }
          return verbindung.query(sql, werte);
        },
        exec: (sql) => verbindung.query(sql),
      }),
  };
  return { runner, versuche };
}

function verfolge(lauf, versuche) {
  const stand = { fehler: null, fertig: false };
  lauf.then(
    () => {
      stand.fertig = true;
    },
    (fehler) => {
      stand.fertig = true;
      stand.fehler = fehler;
    },
  ).finally(() => versuche.quelle.emit("aenderung"));
  return stand;
}

test(
  "Start ohne Konkurrenz: ist die Migrationssperre frei, wird der Start fertig und meldet keine belegte Sperre",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const { runner } = zaehlenderRunner(await db.verbinden());
    const store = makePgStore(runner);
    const log = t.mock.method(console, "log", () => {});

    await store.init();

    const gemeldet = log.mock.calls.some((aufruf) => aufruf.arguments[0] === WARTEMELDUNG);
    assert.equal(gemeldet, false, "bei freier Sperre meldet der Start keine belegte Migrationssperre");
  },
);

test(
  "Startfrist: bleibt die Migrationssperre belegt, wartet der Start bis knapp vor der Startfrist weiter und bricht ab der Startfrist mit Fehler ab",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const halter = await db.verbinden();
    await halter.query("SELECT pg_advisory_lock($1, $2)", [SPERRE_KLASSE, SPERRE_OBJEKT]);
    const { runner, versuche } = zaehlenderRunner(await db.verbinden());
    const store = makePgStore(runner);
    const log = t.mock.method(console, "log", () => queueMicrotask(() => versuche.quelle.emit("aenderung")));
    steuereTestUhr({ art: "anhalten" });

    const lauf = store.init();
    const stand = verfolge(lauf, versuche);
    const gemeldet = () => log.mock.calls.some((aufruf) => aufruf.arguments[0] === WARTEMELDUNG);
    await warteBis(t, { quellen: [versuche.quelle] }, () => gemeldet() || stand.fertig);
    assert.ok(gemeldet(), "bei belegter Sperre meldet der Start die Wartezeile");

    steuereTestUhr({ art: "vorstellen", ms: POOL_GRENZEN.startStatementTimeoutMs - 1 });
    const vorKurzVorFrist = versuche.anzahl;
    await warteBis(
      t,
      { quellen: [versuche.quelle] },
      () => stand.fertig || versuche.anzahl >= vorKurzVorFrist + VERSUCHE_NACH_UHRSPRUNG,
    );
    assert.equal(stand.fehler, null, `eine Millisekunde vor der Startfrist bricht der Start nicht ab: ${stand.fehler}`);
    assert.equal(stand.fertig, false, "solange die Sperre belegt ist, wird der Start nicht fertig");

    steuereTestUhr({ art: "vorstellen", ms: 1 });
    const vorFrist = versuche.anzahl;
    await warteBis(
      t,
      { quellen: [versuche.quelle] },
      () => stand.fertig || versuche.anzahl >= vorFrist + VERSUCHE_NACH_UHRSPRUNG,
    );
    assert.equal(stand.fertig, true, "ab der Startfrist fragt der Start die Sperre nicht weiter ab, sondern bricht ab");
    assert.match(String(stand.fehler?.message), FRISTMELDUNG);
    await assert.rejects(lauf, FRISTMELDUNG);
  },
);
