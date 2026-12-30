import { test } from "node:test";
import assert from "node:assert/strict";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { starteHermesAufEchtemPostgres, starteHermesAufPostgresBisAustritt } from "../anrufe/hermes-mit-postgres.js";
import { makeConfigOverrides } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { config } from "../../src/config.ts";
import { createQueue } from "../../src/nummern/eingang.ts";

const { withConfigOverrides } = makeConfigOverrides(config);
const HTTP_OK = 200;
const EXIT_ABBRUCH = 1;
const ZEITGRENZE_MS = 60_000;
const GEHEIMNIS = "geheim-2991-passwort";
const UNERREICHBAR = `postgres://hermes:${GEHEIMNIS}@127.0.0.1:1/hermes`;
const ABBRUCH_MELDUNG = "[boot] Warteschlange nicht erreichbar - fail-closed, kein Start";
const PGBOSS_TABELLE = "SELECT to_regclass('pgboss.version') AS tabelle";

async function datenbankOhneWarteschlangenRecht(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const datenbank = new URL(db.adresse).pathname.slice(1);
  await mitVerbindung(process.env[POSTGRES_VARIABLE], (verwaltung) => verwaltung.query(`REVOKE CREATE ON DATABASE ${datenbank} FROM ${db.rolle}, PUBLIC`));
  return { adresse: db.adresse, kennwort: decodeURIComponent(new URL(db.adresse).password) };
}

const NUMMERN_WARTESCHLANGE_SPERREN = `
  CREATE FUNCTION pgboss.nummern_sperren() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Anlegen gesperrt'; END $$;
  CREATE TRIGGER nummern_sperren BEFORE INSERT ON pgboss.queue FOR EACH ROW WHEN (NEW.name = 'provision_number') EXECUTE FUNCTION pgboss.nummern_sperren();
`;

async function datenbankOhneAnlegbareNummernWarteschlange(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const vorab = withConfigOverrides({ queueBackend: "pgboss" }, () => createQueue({ connectionString: db.adresse }));
  await vorab.start();
  await vorab.stop();
  await mitVerbindung(db.adresse, (verbindung) => verbindung.query(NUMMERN_WARTESCHLANGE_SPERREN));
  return db;
}

async function healthzStatus(srv) {
  return (await abrufMitFrist(`${srv.localUrl}/healthz`)).status;
}

test(
  "K1b-S1: pgboss mit erreichbarer Datenbank legt beim Hochfahren das pgboss-Schema an, /healthz 200",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbankMitRolle(t);
    if (!db) return;
    const srv = await starteHermesAufEchtemPostgres(db.adresse, { QUEUE_BACKEND: "pgboss" });
    t.after(() => srv.stop());
    assert.equal(await healthzStatus(srv), HTTP_OK);
    const { rows } = await mitVerbindung(db.adresse, (verbindung) => verbindung.query(PGBOSS_TABELLE));
    assert.notEqual(rows[0].tabelle, null, "pgboss.version fehlt: Warteschlange wurde nicht gestartet");
  },
);

test(
  "K1b-B1: kann pgboss sein Schema nicht anlegen, bricht der Start mit Exit 1 ab",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await datenbankOhneWarteschlangenRecht(t);
    if (!db) return;
    const { code, output } = await starteHermesAufPostgresBisAustritt(db.adresse, pgStartUmgebung(db.adresse, { QUEUE_BACKEND: "pgboss" }));
    assert.equal(code, EXIT_ABBRUCH, `erwartet exit 1, Output:\n${output}`);
    assert.ok(output.includes(ABBRUCH_MELDUNG), `Abbruchmeldung fehlt, Output:\n${output}`);
    assert.doesNotMatch(output, /Gateway laeuft/, "darf NICHT gestartet sein");
  },
);

test(
  "Lässt sich die Warteschlange für Nummern nicht anlegen, startet Hermes nicht und nennt den Grund",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await datenbankOhneAnlegbareNummernWarteschlange(t);
    if (!db) return;
    const { code, output } = await starteHermesAufPostgresBisAustritt(db.adresse, pgStartUmgebung(db.adresse, { QUEUE_BACKEND: "pgboss" }));
    assert.equal(code, EXIT_ABBRUCH, `erwartet exit 1, Output:\n${output}`);
    assert.ok(output.includes(`${ABBRUCH_MELDUNG}: Anlegen gesperrt`), `Abbruchmeldung mit Grund fehlt, Output:\n${output}`);
  },
);

test(
  "K1b-B1b: der Abbruch gibt das Passwort aus DATABASE_URL nicht aus",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await datenbankOhneWarteschlangenRecht(t);
    if (!db) return;
    const { code, output } = await starteHermesAufPostgresBisAustritt(db.adresse, pgStartUmgebung(db.adresse, { QUEUE_BACKEND: "pgboss" }));
    assert.equal(code, EXIT_ABBRUCH, `erwartet exit 1, Output:\n${output}`);
    assert.ok(output.includes(ABBRUCH_MELDUNG), `Abbruchmeldung fehlt, Output:\n${output}`);
    assert.ok(!output.includes(db.kennwort), "Passwort darf nicht im Log stehen");
  },
);

test(
  "K1b-M: memory startet ohne Datenbank, kein Verbindungsversuch, /healthz 200",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const srv = await starteHermesAufTestdatenbank({ env: { QUEUE_BACKEND: "memory", DATABASE_URL: UNERREICHBAR } });
    t.after(() => srv.stop());
    assert.equal(await healthzStatus(srv), HTTP_OK);
    assert.ok(!srv.stdout.includes(ABBRUCH_MELDUNG));
  },
);
