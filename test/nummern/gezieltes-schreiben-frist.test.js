import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import pg from "pg";

import { POOL_GRENZEN } from "../../src/utils/pg-pool.ts";
import { poolAufPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { neuePglite } from "../pglite-helfer.js";

const ADRESSE = "postgres://postgres@127.0.0.1:1/postgres";
const FRIST_MELDUNG = "[pg] gezieltes Schreiben der Nummern: Frist abgelaufen";
const ABLEHNUNG = "Testaufbau: Nummer gesperrt";
const NUMMER_ANLEGEN = /^INSERT INTO number/;
const ZEITGRENZE_MS = 120_000;

const db = await neuePglite();
const haengende = [];
const freigaben = [];
const aenderungen = new EventEmitter();
let haengtBei = null;

function haengenLoesen() {
  haengtBei = null;
  for (const ablehnen of haengende.splice(0)) ablehnen(new Error("Testaufbau: Verbindung beendet"));
}

poolAufPglite(db, { exklusiv: false });
const PoolAufPglite = pg.Pool;
pg.Pool = class HaengenderPool extends PoolAufPglite {
  async connect() {
    const client = await super.connect();
    return {
      query(text, params) {
        if (!haengtBei?.test(text)) return client.query(text, params);
        return new Promise((_erfuellen, ablehnen) => {
          haengende.push(ablehnen);
          aenderungen.emit("aenderung");
        });
      },
      release(fehler) {
        freigaben.push(fehler?.message ?? null);
        aenderungen.emit("aenderung");
        if (!fehler) return;
        db.query("ROLLBACK");
        haengenLoesen();
      },
    };
  }
};

Object.assign(process.env, pgSpeicherUmgebung(ADRESSE));
const speicher = await import("../../src/store.js").then(oeffneSpeicherAn);
await speicher.drainFlushes();
const { warteBis } = await import("../pg-helpers.js");

const runde = () => new Promise((fertig) => setImmediate(fertig));

async function bisHaengt(t) {
  await warteBis(t, { quellen: [aenderungen] }, () => haengende.length > 0);
  assert.equal(haengende.length, 1);
}

async function mandantMitUngeschriebenerNummer(tenantId, numberId) {
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [tenantId]);
  assert.equal(await speicher.ensureTenant(tenantId), true);
  speicher
    .load()
    .numbers.push({
      id: numberId,
      tenantId,
      provider: "telnyx",
      status: "provisioning",
      country: "US",
    });
}

const nummernIn = async (tenantId) =>
  (await db.query("SELECT id, status FROM number WHERE tenant_id = $1 ORDER BY id", [tenantId]))
    .rows;

function ausgangVon(lauf) {
  const ausgang = { stand: "offen" };
  ausgang.ende = lauf.then(
    () => {
      ausgang.stand = "geschrieben";
      aenderungen.emit("aenderung");
    },
    (fehler) => {
      ausgang.stand = fehler.message;
      aenderungen.emit("aenderung");
    },
  );
  return ausgang;
}

test("K3: haengt das Schreiben, bricht es nach der Flush-Frist ab, die Verbindung wird verworfen und das folgende Speichern schreibt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_frist_haengt";
  await mandantMitUngeschriebenerNummer(tenantId, "num_frist_haengt");
  haengtBei = NUMMER_ANLEGEN;
  freigaben.length = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const schreiben = ausgangVon(speicher.nummernSichern(tenantId));
  await bisHaengt(t);
  t.after(haengenLoesen);
  haengtBei = null;
  const speichern = ausgangVon(speicher.save());

  t.mock.timers.tick(POOL_GRENZEN.flushStatementTimeoutMs - 1);
  await runde();
  assert.equal(schreiben.stand, "offen");
  assert.equal(speichern.stand, "offen");
  assert.deepEqual(freigaben, []);

  t.mock.timers.tick(1);
  await warteBis(t, { quellen: [aenderungen] }, () => schreiben.stand !== "offen" && freigaben.length > 0);
  assert.equal(schreiben.stand, FRIST_MELDUNG);
  assert.equal(freigaben[0], FRIST_MELDUNG);

  await speichern.ende;
  await speicher.drainFlushes();
  assert.equal(speichern.stand, "geschrieben");
  assert.deepEqual(freigaben, [FRIST_MELDUNG, null]);
  assert.deepEqual(await nummernIn(tenantId), [{ id: "num_frist_haengt", status: "provisioning" }]);
});

test("K3: ein Schreiben vor Fristablauf gelingt und die Verbindung geht in den Pool zurueck", async () => {
  const tenantId = "t_frist_gelingt";
  await mandantMitUngeschriebenerNummer(tenantId, "num_frist_gelingt");
  freigaben.length = 0;

  await speicher.nummernSichern(tenantId);

  assert.deepEqual(freigaben, [null]);
  assert.deepEqual(await nummernIn(tenantId), [{ id: "num_frist_gelingt", status: "provisioning" }]);
});

test("K3: eine abgelehnte Zeile ist kein Haenger, die Verbindung geht in den Pool zurueck", async () => {
  const tenantId = "t_frist_abgelehnt";
  await mandantMitUngeschriebenerNummer(tenantId, "num_frist_abgelehnt");
  await db.exec(`
    CREATE FUNCTION test_frist_gesperrt() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION '${ABLEHNUNG}'; END $$;
    CREATE TRIGGER test_frist_gesperrt BEFORE INSERT ON number
      FOR EACH ROW WHEN (NEW.id = 'num_frist_abgelehnt') EXECUTE FUNCTION test_frist_gesperrt();`);
  freigaben.length = 0;

  await assert.rejects(speicher.nummernSichern(tenantId), { message: ABLEHNUNG });

  assert.deepEqual(freigaben, [null]);
  await db.exec("DROP TRIGGER test_frist_gesperrt ON number;");
});
