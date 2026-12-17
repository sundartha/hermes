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
const PRUEFUNG_KAPUTT = "Testaufbau: Pruefung nicht lesbar";
const COMMIT = /^COMMIT/;
const PRUEFUNG = /FROM number\b.*ANY/s;
const ABFOLGE_PRUEFUNG = ["ROLLBACK", "BEGIN", "SELECT", "SELECT", "SELECT", "COMMIT"];
const ZEITGRENZE_MS = 120_000;

const db = await neuePglite();
const haengende = [];
const haengt = new EventEmitter();
let plan = { haengtCommit: "nie", pruefungKaputt: false };
let nummerAngelegt = false;
const gesendet = [];
const pruefAbfragen = [];
let haengIndex = -1;

function haengenLoesen() {
  for (const ablehnen of haengende.splice(0)) ablehnen(new Error("Testaufbau: Verbindung beendet"));
}

poolAufPglite(db, { exklusiv: false });
const PoolAufPglite = pg.Pool;
pg.Pool = class HaengenderPool extends PoolAufPglite {
  async connect() {
    const client = await super.connect();
    return {
      async query(text, params) {
        gesendet.push(text.trim().split(/\s+/)[0]);
        if (/FROM (number|provisioning_job)\b.*ANY/s.test(text)) pruefAbfragen.push({ text, params });
        if (/^INSERT INTO number/.test(text)) nummerAngelegt = true;
        if (plan.pruefungKaputt && PRUEFUNG.test(text)) throw new Error(PRUEFUNG_KAPUTT);
        if (nummerAngelegt && COMMIT.test(text) && plan.haengtCommit !== "nie") {
          nummerAngelegt = false;
          haengIndex = gesendet.length - 1;
          const vorher = plan.haengtCommit;
          plan = { ...plan, haengtCommit: "nie" };
          if (vorher === "danach") await client.query(text, params);
          return new Promise((_erfuellen, ablehnen) => {
            haengende.push(ablehnen);
            haengt.emit("aenderung");
          });
        }
        return client.query(text, params);
      },
      release(fehler) {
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

function mandantNummerNeu(tenantId, numberId) {
  const zustand = speicher.load();
  zustand.numbers.push({ id: numberId, tenantId, provider: "telnyx", status: "provisioning", country: "US" });
  zustand.provisioningJobs.push({
    id: `job_${numberId}`,
    tenantId,
    numberId,
    kind: "provision_number",
    status: "queued",
    idempotencyKey: `job_${numberId}`,
    createdAt: "2026-11-30T10:00:00.000Z",
    attempts: 0,
  });
}

async function mandantMitNeuerNummer(tenantId, numberId) {
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [tenantId]);
  assert.equal(await speicher.ensureTenant(tenantId), true);
  mandantNummerNeu(tenantId, numberId);
}

function anlage(tenantId) {
  return speicher.nummernSichern(tenantId, { neuanlageZuruecknehmen: true });
}

async function mitAbgelaufenerFrist(t, tenantId) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(haengenLoesen);
  const ergebnis = anlage(tenantId).then(
    () => "gelungen",
    (fehler) => fehler.message,
  );
  await warteBis(t, { quellen: [haengt] }, () => haengende.length > 0);
  assert.equal(haengende.length, 1);
  t.mock.timers.tick(POOL_GRENZEN.flushStatementTimeoutMs);
  return ergebnis;
}

const imSpeicher = (liste, tenantId) => {
  const zeilen = speicher.load()[liste];
  return zeilen.filter((zeile) => zeile.tenantId === tenantId).map((zeile) => zeile.id);
};

const inDatenbank = async (tenantId, tabelle) =>
  (await db.query(`SELECT id FROM ${tabelle} WHERE tenant_id = $1 ORDER BY id`, [tenantId])).rows.map(({ id }) => id);

test("K1: laeuft die Frist nach gesendetem COMMIT ab, bleiben Nummer und Auftrag im Speicherstand und genau einmal in der Datenbank, ein zweiter Aufruf legt nichts daneben an", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_k1_committet";
  const fremd = "t_k1_fremd";
  await mandantMitNeuerNummer(tenantId, "num_k1");
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [fremd]);
  plan = { haengtCommit: "danach", pruefungKaputt: false };
  gesendet.length = 0;

  assert.equal(await mitAbgelaufenerFrist(t, tenantId), FRIST_MELDUNG);
  assert.equal(gesendet[haengIndex], "COMMIT");
  assert.deepEqual(gesendet.slice(haengIndex + 1), ABFOLGE_PRUEFUNG);

  assert.deepEqual(imSpeicher("numbers", tenantId), ["num_k1"]);
  assert.equal(imSpeicher("provisioningJobs", tenantId).length, 1);
  assert.deepEqual(await inDatenbank(tenantId, "number"), ["num_k1"]);
  assert.equal((await inDatenbank(tenantId, "provisioning_job")).length, 1);
  assert.deepEqual(await inDatenbank(fremd, "number"), []);

  t.mock.timers.reset();
  await anlage(tenantId);
  speicher.save();
  await speicher.drainFlushes();
  assert.deepEqual(await inDatenbank(tenantId, "number"), ["num_k1"]);
  assert.deepEqual(imSpeicher("numbers", tenantId), ["num_k1"]);
});

test("K2: laeuft die Frist ab, bevor das COMMIT angekommen ist, wird die Neuanlage zurueckgenommen und ein zweiter Versuch legt neu an", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_k2_nicht_committet";
  await mandantMitNeuerNummer(tenantId, "num_k2");
  plan = { haengtCommit: "davor", pruefungKaputt: false };

  assert.equal(await mitAbgelaufenerFrist(t, tenantId), FRIST_MELDUNG);

  assert.deepEqual(imSpeicher("numbers", tenantId), []);
  assert.deepEqual(imSpeicher("provisioningJobs", tenantId), []);
  assert.deepEqual(await inDatenbank(tenantId, "number"), []);

  t.mock.timers.reset();
  mandantNummerNeu(tenantId, "num_k2_neu");
  await anlage(tenantId);
  assert.deepEqual(await inDatenbank(tenantId, "number"), ["num_k2_neu"]);
  assert.equal((await inDatenbank(tenantId, "provisioning_job")).length, 1);
});

test("K3: scheitert die Pruefung, ob committet wurde, bleibt die Zeile im Speicherstand, der Fehler wird gemeldet und die Datenbank zaehlt die Nummer einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_k3_pruefung";
  await mandantMitNeuerNummer(tenantId, "num_k3");
  plan = { haengtCommit: "danach", pruefungKaputt: true };
  gesendet.length = 0;

  assert.equal(await mitAbgelaufenerFrist(t, tenantId), FRIST_MELDUNG);
  assert.equal(gesendet.at(-1), "ROLLBACK");

  assert.deepEqual(imSpeicher("numbers", tenantId), ["num_k3"]);
  assert.deepEqual(await inDatenbank(tenantId, "number"), ["num_k3"]);
});

test("K4: eine bestehende Zeile desselben Mandanten und die Zeile eines fremden Mandanten bleiben in allen Faellen unberuehrt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_k4_bestehend";
  const fremd = "t_k4_fremd";
  await mandantMitNeuerNummer(tenantId, "num_k4_alt");
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [fremd]);
  assert.equal(await speicher.ensureTenant(fremd), true);
  mandantNummerNeu(fremd, "num_k4_fremd");
  await speicher.nummernSichern(tenantId);
  await speicher.nummernSichern(fremd);
  mandantNummerNeu(tenantId, "num_k4_neu");
  plan = { haengtCommit: "danach", pruefungKaputt: false };
  gesendet.length = 0;
  pruefAbfragen.length = 0;

  assert.equal(await mitAbgelaufenerFrist(t, tenantId), FRIST_MELDUNG);
  assert.deepEqual(gesendet.slice(haengIndex + 1), ABFOLGE_PRUEFUNG);
  assert.deepEqual(
    pruefAbfragen.map(({ text, params }) => [/FROM number\b/.test(text), params]),
    [
      [true, [tenantId, ["num_k4_neu"]]],
      [false, [tenantId, ["job_num_k4_neu"]]],
    ],
  );

  assert.deepEqual(await inDatenbank(tenantId, "number"), ["num_k4_alt", "num_k4_neu"]);
  assert.deepEqual(imSpeicher("numbers", tenantId), ["num_k4_alt", "num_k4_neu"]);
  assert.deepEqual(await inDatenbank(fremd, "number"), ["num_k4_fremd"]);
  assert.deepEqual(imSpeicher("numbers", fremd), ["num_k4_fremd"]);
});
