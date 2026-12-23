import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, schemaMitStartdatenAnlegen } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./echtes-postgres.js";
import {
  KUNDEN_INDIZES,
  TABELLEN,
  entfernteIndizesFehlen,
  indizesSindAngelegt,
  indizesUndEintragEntfernen,
  keineGleichwertigenIndizes,
  kundenIndizes,
  migrationEinmalEingetragen,
} from "./kunden-indizes.js";
import { sperrAenderungen } from "./sperr-aenderungen.js";
import { nebenherBis, starteHermesAufEchtemPostgres, starteHermesNebenher } from "../anrufe/hermes-mit-postgres.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const PORT_ZEILE = /localhost:(\d+)/;
const TOKEN = { HERMES_DEPLOY_TOKEN: "f4-kunden-indizes-deploy-token-mindestens-32" };
const KUNDE = "k-indizes";
const ANRUF_ANLEGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
  VALUES ($1, '${KUNDE}', $1 || '-strom', 'outbound', 'completed', '2026-12-01T10:00:00.000Z')`;
const INDEXBAU_WARTET = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE 'CREATE INDEX%'`;
const INDEX_OID = "SELECT oid FROM pg_class WHERE relname = $1";
const INDEX_GUELTIG = `SELECT x.indisvalid FROM pg_index x JOIN pg_class c ON c.oid = x.indexrelid WHERE c.relname = $1`;

async function gestartetUndGestoppt(adresse) {
  const prozess = await starteHermesAufEchtemPostgres(adresse, TOKEN);
  try {
    return (await abrufMitFrist(`${prozess.localUrl}/healthz`)).status;
  } finally {
    await prozess.stop();
  }
}

async function ohneIndizesMitKunde(verbindung, anrufe) {
  await indizesUndEintragEntfernen((text, werte) => verbindung.query(text, werte));
  await verbindung.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [KUNDE]);
  for (const id of anrufe) await verbindung.query(ANRUF_ANLEGEN, [id]);
}

async function healthzStatus(instanz) {
  const treffer = PORT_ZEILE.exec(instanz.ausgabe());
  return (await abrufMitFrist(`http://localhost:${treffer[1]}/healthz`)).status;
}

test(
  "Kriterium 1 auf echtem Postgres: startet Hermes auf einer leeren Datenbank, stehen die elf Indizes je Kunde gültig da, der Index ohne Leseweg fehlt, und die Migration ist einmal eingetragen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    assert.equal(await gestartetUndGestoppt(db.adresse), HTTP_OK);
    const verbindung = await db.verbinden();
    const abfrage = (text, werte) => verbindung.query(text, werte);
    indizesSindAngelegt(await kundenIndizes(abfrage));
    await entfernteIndizesFehlen(abfrage);
    await migrationEinmalEingetragen(abfrage);
    await keineGleichwertigenIndizes(abfrage);
  },
);

test(
  "Kriterium 4: besteht vor dem Start schon ein gültiger Index call_tenant_seq_idx, startet Hermes, der Index bleibt derselbe (gleiche oid, nicht verworfen und neu gebaut) und die Migration wird eingetragen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    assert.equal(await gestartetUndGestoppt(db.adresse), HTTP_OK);
    const verbindung = await db.verbinden();
    const abfrage = (text, werte) => verbindung.query(text, werte);
    await indizesUndEintragEntfernen(abfrage);
    await verbindung.query("CREATE INDEX call_tenant_seq_idx ON call (tenant_id, seq DESC)");
    const vorher = await verbindung.query(INDEX_OID, ["call_tenant_seq_idx"]);

    assert.equal(await gestartetUndGestoppt(db.adresse), HTTP_OK);
    const nachher = await verbindung.query(INDEX_OID, ["call_tenant_seq_idx"]);
    assert.deepEqual(nachher.rows, vorher.rows, "ein gültiger Index wird beim Start nicht verworfen und neu gebaut");
    indizesSindAngelegt(await kundenIndizes(abfrage));
    await migrationEinmalEingetragen(abfrage);
  },
);

test(
  "Kriterium 4: besteht vor dem Start ein ungültiger Index call_tenant_seq_idx aus einem abgebrochenen Bau, ist er nach dem Start gültig und hat seine Definition",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    assert.equal(await gestartetUndGestoppt(db.adresse), HTTP_OK);
    const verbindung = await db.verbinden();
    await ohneIndizesMitKunde(verbindung, ["ki-1", "ki-2"]);
    await assert.rejects(verbindung.query("CREATE UNIQUE INDEX CONCURRENTLY call_tenant_seq_idx ON call (tenant_id)"));
    const vorher = await verbindung.query(INDEX_GUELTIG, ["call_tenant_seq_idx"]);
    assert.deepEqual(vorher.rows, [{ indisvalid: false }], "der abgebrochene Bau hinterlässt einen ungültigen Index");

    assert.equal(await gestartetUndGestoppt(db.adresse), HTTP_OK);
    const abfrage = (text, werte) => verbindung.query(text, werte);
    const indizes = await kundenIndizes(abfrage);
    assert.deepEqual(
      indizes.filter((zeile) => zeile.indexname === "call_tenant_seq_idx"),
      [{ indexname: "call_tenant_seq_idx", indexdef: KUNDEN_INDIZES.call_tenant_seq_idx, indisvalid: true }],
    );
    indizesSindAngelegt(indizes);
    await migrationEinmalEingetragen(abfrage);
  },
);

const GEFUELLT = "k-gefuellt";
const BESTAND_SAEEN = [
  `INSERT INTO tenant (id, status) VALUES ('${GEFUELLT}', 'active')`,
  `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
     SELECT 'kg-' || n, '${GEFUELLT}', 'kg-strom-' || n, 'outbound', 'completed', '2026-12-01T10:00:00.000Z' FROM generate_series(1, 50) AS n`,
  `INSERT INTO transcript_segment (call_id, tenant_id, role, text, at)
     SELECT id, tenant_id, 'agent', 'Guten Tag', started_at FROM call WHERE tenant_id = '${GEFUELLT}'`,
  `INSERT INTO action_item (id, tenant_id, call_id, text, type, done, created_at)
     SELECT 'kg-punkt-' || n, '${GEFUELLT}', 'kg-' || n, 'Rückruf', 'task', false, '2026-12-01T10:05:00.000Z' FROM generate_series(1, 50) AS n`,
  `INSERT INTO notification (id, tenant_id, title, body, call_id, at)
     SELECT 'kg-meldung-' || n, '${GEFUELLT}', 'Anruf beendet', 'Zusammenfassung', 'kg-' || n, '2026-12-01T10:06:00.000Z' FROM generate_series(1, 50) AS n`,
  `INSERT INTO number (id, tenant_id, e164, provider, status, country)
     SELECT 'kg-nummer-' || n, '${GEFUELLT}', '+4930555000' || lpad(n::text, 2, '0'), 'telnyx', 'active', 'DE' FROM generate_series(1, 3) AS n`,
  `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at)
     SELECT 'kg-nutzung-' || n, '${GEFUELLT}', 'kg-' || n, 'call_minutes', 2, 10, '2026-12-01T10:07:00.000Z' FROM generate_series(1, 50) AS n`,
  `INSERT INTO call_cost_evidence (id, tenant_id, call_id, traeger, reife)
     SELECT 'kg-beleg-' || n, '${GEFUELLT}', 'kg-' || n, 'telnyx', 'geschaetzt' FROM generate_series(1, 50) AS n`,
];
const ABBILD_SQL = TABELLEN.map(
  (tabelle) => `SELECT '${tabelle}' AS tabelle, count(*)::int AS anzahl, md5(string_agg(z::text, '|' ORDER BY z.id)) AS inhalt
     FROM ${tabelle} z WHERE z.tenant_id = '${GEFUELLT}'`,
).join(" UNION ALL ");

async function bestandsAbbild(verbindung) {
  const { rows } = await verbindung.query(`SELECT * FROM (${ABBILD_SQL}) a ORDER BY tabelle`);
  return rows;
}

test(
  "Kriterium 5: auf einer gefüllten Datenbank ohne die Migration startet Hermes, legt alle Indizes gültig an und lässt jede Zeile unverändert",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    assert.equal(await gestartetUndGestoppt(db.adresse), HTTP_OK);
    const verbindung = await db.verbinden();
    const abfrage = (text, werte) => verbindung.query(text, werte);
    for (const text of BESTAND_SAEEN) await verbindung.query(text);
    await indizesUndEintragEntfernen(abfrage);
    const vorher = await bestandsAbbild(verbindung);
    assert.equal(vorher.length, TABELLEN.length);
    assert.ok(vorher.every((zeile) => zeile.anzahl > 0), "jede Tabelle hat Bestand");

    assert.equal(await gestartetUndGestoppt(db.adresse), HTTP_OK);
    indizesSindAngelegt(await kundenIndizes(abfrage));
    await migrationEinmalEingetragen(abfrage);
    assert.deepEqual(await bestandsAbbild(verbindung), vorher, "jede Zeile des Bestands ist unverändert da");
  },
);

test(
  "Kriterium 6: hält eine Sitzung eine offene Änderung an call, während Hermes die Indizes anlegt, schreiben Anrufe mit lock_timeout 1s weiter, und nach COMMIT wird Hermes bereit",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    assert.equal(await gestartetUndGestoppt(db.adresse), HTTP_OK);
    const verwaltung = await db.verbinden();
    await ohneIndizesMitKunde(verwaltung, ["kl-1", "kl-2"]);
    const offen = await db.verbinden();
    await offen.query("BEGIN");
    await offen.query("UPDATE call SET goal = 'offen' WHERE id = 'kl-1'");
    const sperren = await sperrAenderungen(t, db.adresse);

    const [instanz] = starteHermesNebenher(t, db.adresse, [TOKEN]);
    const indexbauWartet = async () => {
      const { rows } = await verwaltung.query(INDEXBAU_WARTET);
      return rows[0].anzahl > 0;
    };
    await nebenherBis(
      t,
      { instanzen: [instanz], quellen: [sperren] },
      async () => PORT_ZEILE.test(instanz.ausgabe()) || (await indexbauWartet()),
    );
    assert.equal(await indexbauWartet(), true, `Hermes legt die Indizes an, während die Änderung offen ist:\n${instanz.ausgabe()}`);

    const anruf = await db.verbinden();
    await anruf.query("SET lock_timeout = '1s'");
    await anruf.query(ANRUF_ANLEGEN, ["kl-3"]);
    await anruf.query("UPDATE call SET goal = 'weiter' WHERE id = 'kl-2'");

    await offen.query("COMMIT");
    assert.equal(await instanz.bereit, true, instanz.ausgabe());
    await nebenherBis(t, { instanzen: [instanz] }, () => PORT_ZEILE.test(instanz.ausgabe()));
    assert.equal(await healthzStatus(instanz), HTTP_OK);
    const abfrage = (text, werte) => verwaltung.query(text, werte);
    indizesSindAngelegt(await kundenIndizes(abfrage));
    await migrationEinmalEingetragen(abfrage);
  },
);

const SITZUNG_SQL = `SELECT current_setting('lock_timeout') AS lock_timeout, current_setting('statement_timeout') AS statement_timeout,
  coalesce(current_setting('app.current_tenant', true), '') AS current_tenant`;

function anbindung(arbeiter) {
  return { query: (sql, werte) => arbeiter.query(sql, werte), exec: (sql) => arbeiter.query(sql) };
}

function startVerbindung(arbeiter) {
  return { withClient: (fn) => fn(anbindung(arbeiter)) };
}

async function sitzungNach(db, start) {
  const arbeiter = await db.verbinden();
  await start(arbeiter);
  const { rows } = await arbeiter.query(SITZUNG_SQL);
  return { sitzung: rows[0], abfrage: (text, werte) => arbeiter.query(text, werte) };
}

const hermesStart = (arbeiter) => makePgStore(startVerbindung(arbeiter)).init();
const migrationslauf = (arbeiter) => schemaMitStartdatenAnlegen(anbindung(arbeiter));

test(
  "Kriterium 7: nach dem Start mit der Migration der Indizes trägt die Startverbindung keine Sperrfrist der Migration weiter",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const mitMigration = await sitzungNach(db, hermesStart);
    await migrationEinmalEingetragen(mitMigration.abfrage);
    assert.equal(mitMigration.sitzung.lock_timeout, "0");
    assert.deepEqual(mitMigration.sitzung, (await sitzungNach(db, hermesStart)).sitzung, "die Startverbindung steht wie nach einem Start ohne ausstehende Migration");
  },
);

test(
  "Kriterium 7: nach dem Migrationslauf mit der Migration der Indizes stehen Sperrfrist, Anweisungsfrist und Kundenkontext der Verbindung wie nach einem Lauf ohne sie",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const mitMigration = await sitzungNach(db, migrationslauf);
    await migrationEinmalEingetragen(mitMigration.abfrage);
    const ohneMigration = await sitzungNach(db, migrationslauf);
    assert.deepEqual(
      mitMigration.sitzung,
      ohneMigration.sitzung,
      "lock_timeout, statement_timeout und app.current_tenant stehen wie nach einem Lauf ohne ausstehende Migration",
    );
  },
);
