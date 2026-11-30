import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { POOL_GRENZEN } from "../../src/utils/pg-pool.ts";
import { BASE_ENV } from "../helpers.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { aufraeumenVormerken, vorlage } from "../pglite-helfer.js";
import { poolAufPglite } from "../abrechnung/server-mit-testdatenbank.js";

const ZEITGRENZE_MS = 20_000;
const FRIST_MELDUNG = "[pg] nummern sichern: Frist abgelaufen";
const NUMMER_ANLEGEN = /^INSERT INTO number/;

const freigaben = [];
const haengende = [];
const verbindung = { haengtBei: null, vergiftet: false, aufgegeben: false, erreicht: () => {} };
let store = null;

function haengen() {
  if (verbindung.aufgegeben) return Promise.reject(new Error("Testende"));
  return new Promise((_fertig, ablehnen) => {
    haengende.push(ablehnen);
    verbindung.erreicht();
  });
}

function haengbar(db, client) {
  let tot = verbindung.vergiftet;
  return {
    query: (text, parameter) => {
      tot ||= Boolean(verbindung.haengtBei?.test(text));
      return tot ? haengen() : client.query(text, parameter);
    },
    release: (fehler) => {
      freigaben.push(fehler);
      if (tot && !fehler) verbindung.vergiftet = true;
      if (tot) return db.query("ROLLBACK").then(() => client.release());
      return client.release();
    },
  };
}

async function datenbankAnlegen() {
  Object.assign(process.env, BASE_ENV, pgSpeicherUmgebung("postgres://frist-attrappe.invalid/hermes"), {
    SESSION_SECRET: "frist-signierwert",
  });
  const anlegen = aufraeumenVormerken(() => store);
  const db = await anlegen(await vorlage("leer", async () => {}, []));
  await db.exec(`CREATE ROLE frist_app NOSUPERUSER NOBYPASSRLS;
    GRANT CREATE, USAGE ON SCHEMA public TO frist_app;
    SET ROLE frist_app;`);
  poolAufPglite(db);
  const verbinden = pg.Pool.prototype.connect;
  pg.Pool.prototype.connect = async function haengendVerbinden() {
    return haengbar(db, await verbinden.call(this));
  };
  return db;
}

const db = await datenbankAnlegen();
store = await import("../../src/store.js");
await store.oeffneSpeicher();

function mandantMitNummer(tenantId, numberId) {
  const zustand = store.load();
  zustand.tenants.push({ id: tenantId, status: "active" });
  zustand.numbers.push({ id: numberId, tenantId, provider: "telnyx", status: "requested", country: "US" });
}

const nummernVon = (tenantId) =>
  db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    return (await transaktion.query("SELECT id, status FROM number WHERE tenant_id = $1", [tenantId])).rows;
  });

const ereignisRunde = () =>
  new Promise((fertig) => {
    setImmediate(fertig);
  });

function beobachtet(lauf) {
  const stand = { ausgang: "offen" };
  lauf.then(
    () => {
      stand.ausgang = "geschrieben";
    },
    (fehler) => {
      stand.ausgang = fehler.message;
    },
  );
  return stand;
}

function aufgeben() {
  verbindung.haengtBei = null;
  verbindung.aufgegeben = true;
  for (const ablehnen of haengende.splice(0)) ablehnen(new Error("Testende"));
}

test(
  "K3: haengt das Schreiben, bricht es nach der Flush-Frist ab, die Verbindung wird verworfen und das folgende Speichern schreibt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    t.after(aufgeben);
    mandantMitNummer("t_haengt", "num_haengt");
    const erreicht = new Promise((fertig) => {
      verbindung.erreicht = fertig;
    });
    verbindung.haengtBei = NUMMER_ANLEGEN;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await ereignisRunde();
    freigaben.length = 0;
    const protokoll = t.mock.method(console, "error", () => {});

    const stand = beobachtet(store.nummernSichern("t_haengt"));
    await erreicht;
    t.mock.timers.tick(POOL_GRENZEN.flushStatementTimeoutMs - 1);
    await ereignisRunde();
    assert.equal(stand.ausgang, "offen");
    t.mock.timers.tick(1);
    await ereignisRunde();
    assert.equal(stand.ausgang, FRIST_MELDUNG);
    t.mock.timers.reset();
    verbindung.haengtBei = null;
    assert.deepEqual(freigaben.map((fehler) => fehler?.message), [FRIST_MELDUNG]);
    assert.deepEqual(protokoll.mock.calls.map((aufruf) => aufruf.arguments), [[FRIST_MELDUNG]]);

    store.save();
    await store.drainFlushes();
    assert.deepEqual(await nummernVon("t_haengt"), [{ id: "num_haengt", status: "requested" }]);
  },
);

test("K3: eine abgelehnte Zeile ist kein Haenger, die Verbindung geht in den Pool zurueck", { timeout: ZEITGRENZE_MS }, async () => {
  await db.exec(`RESET ROLE;
    CREATE FUNCTION test_abgelehnt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: abgelehnt'; END $$;
    CREATE TRIGGER test_abgelehnt BEFORE INSERT ON number FOR EACH ROW WHEN (NEW.id = 'num_abgelehnt') EXECUTE FUNCTION test_abgelehnt();
    SET ROLE frist_app;`);
  mandantMitNummer("t_abgelehnt", "num_abgelehnt");
  freigaben.length = 0;

  await assert.rejects(store.nummernSichern("t_abgelehnt"), /Testaufbau: abgelehnt/);

  assert.deepEqual(freigaben, [undefined]);
});
