import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { json } from "node:stream/consumers";
import { test } from "node:test";
import pg from "pg";

import { POOL_GRENZEN } from "../../src/utils/pg-pool.ts";
import { poolAufPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { mitAntwortfrist } from "../gemeinsam/antwortfrist.mjs";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { SWEEP_FEHLER, SWEEP_FINGERABDRUCK, passendeLeitung, sweepeLeitungen } from "../gemeinsam/trunk-sweep-lauf.js";
import { operatorAuthPassThrough, startRouterApp } from "../operator-route-app.js";
import { neuePglite } from "../pglite-helfer.js";

const ADRESSE = "postgres://postgres@127.0.0.1:1/postgres";
const STARTNUMMER_ANLEGEN = /^\s*INSERT\s+INTO\s+number\b/i;
const NUMMER_AENDERN = /^\s*UPDATE\s+number\b/i;
const ZEITGRENZE_MS = 120_000;
const RUNDEN_NACH_DER_FRIST = 200;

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
const { makeOnboardRoutes } = await import("../../src/kundenkonto/routen/api-onboard.js");
const { OHNE_EL_ZUGANG, withConfigNamespaces } = await import("../config-namespaces-helper.js");

const runde = () => new Promise((fertig) => setImmediate(fertig));

async function bisHaengt(t) {
  await warteBis(t, { quellen: [aenderungen] }, () => haengende.length > 0);
  assert.equal(haengende.length, 1);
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

test("Haengt das Schreiben eines Trunk-Belegs, meldet der Sweep nach der Frist einen Fehler, die Verbindung wird verworfen und der naechste Sweep schreibt den Beleg", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_frist_beleg";
  const e164 = "+12025558372";
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [tenantId]);
  await db.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_agent_phone_number_id)
     VALUES ('num_frist_beleg', $1, $2, 'telnyx', 'active', 'phnum_frist_beleg')`,
    [tenantId, e164],
  );
  const sweepe = () =>
    sweepeLeitungen({
      nummern: speicher.speicherBereiche(speicher).nummern,
      leitungen: { phnum_frist_beleg: () => passendeLeitung(e164) },
      jetztIso: "2026-12-23T09:30:00.000Z",
    });
  const verworfen = () => freigaben.filter((meldung) => meldung !== null);
  haengtBei = NUMMER_AENDERN;
  freigaben.length = 0;
  t.after(haengenLoesen);
  t.mock.timers.enable({ apis: ["setTimeout"] });

  let zeilen = null;
  const ersterSweep = sweepe().then((ergebnis) => {
    zeilen = ergebnis;
    aenderungen.emit("aenderung");
  });
  await warteBis(t, { quellen: [aenderungen] }, () => haengende.length > 0 || zeilen !== null);
  assert.equal(haengende.length, 1, `der Sweep schreibt den Beleg in die Datenbank, stattdessen endete er mit: ${zeilen?.join(" | ")}`);
  haengtBei = null;

  t.mock.timers.tick(POOL_GRENZEN.flushStatementTimeoutMs - 1);
  await runde();
  assert.equal(zeilen, null, "vor Ablauf der Frist wartet der Sweep");
  assert.deepEqual(verworfen(), []);

  t.mock.timers.tick(1);
  await ersterSweep;
  assert.equal(zeilen.at(-1), SWEEP_FEHLER);
  assert.equal(verworfen().length, 1, "die haengende Verbindung geht nicht in den Pool zurueck");

  const zweiter = await sweepe();
  assert.equal(zweiter.includes(SWEEP_FEHLER), false, zweiter.join(" | "));
  const { rows } = await db.query("SELECT el_inbound_trunk_zugang_fp AS fingerabdruck FROM number WHERE id = 'num_frist_beleg'");
  assert.deepEqual(rows, [{ fingerabdruck: SWEEP_FINGERABDRUCK }]);
});

test("Haengt das Anlegen der Startnummer, meldet es nach der Frist einen Fehler, die Verbindung wird verworfen, und der naechste Versuch legt Kunde und Nummer an", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_frist_startnummer";
  const e164 = "+12025558373";
  const verworfen = () => freigaben.filter((meldung) => meldung !== null);
  haengtBei = STARTNUMMER_ANLEGEN;
  freigaben.length = 0;
  t.after(haengenLoesen);
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const anlegen = ausgangVon(speicher.bootstrapTenant(e164, tenantId, "telnyx"));
  await bisHaengt(t);
  haengtBei = null;
  t.mock.timers.tick(POOL_GRENZEN.flushStatementTimeoutMs - 1);
  await runde();
  assert.equal(anlegen.stand, "offen");

  t.mock.timers.tick(1);
  for (let warten = 0; warten < RUNDEN_NACH_DER_FRIST && anlegen.stand === "offen"; warten += 1) await runde();
  assert.notEqual(anlegen.stand, "offen", "nach Ablauf der Frist wartet das Anlegen nicht weiter");
  assert.notEqual(anlegen.stand, "geschrieben");
  assert.equal(verworfen().length, 1, "die haengende Verbindung geht nicht in den Pool zurueck");

  await speicher.bootstrapTenant(e164, tenantId, "telnyx");
  const { rows } = await db.query("SELECT e164, status FROM number WHERE tenant_id = $1", [tenantId]);
  assert.deepEqual(rows, [{ e164, status: "active" }]);
});

function meldeAn(basis, tenantId) {
  return new Promise((fertig, gescheitert) => {
    const anfrage = mitAntwortfrist(http.request(`${basis}/api/onboard`, { method: "POST", agent: false, headers: { "Content-Type": "application/json" } }, (antwort) => {
      json(antwort).then((koerper) => fertig({ ...koerper, status: antwort.statusCode }), gescheitert);
    }));
    anfrage.on("error", gescheitert).end(JSON.stringify({ tenantId }));
  });
}

for (const { was, haengt } of [
  { was: "des Kunden", haengt: /^\s*INSERT\s+INTO\s+tenant\b/i },
  { was: "der Nummer", haengt: STARTNUMMER_ANLEGEN },
]) {
  test(`Haengt bei der Anmeldung eines neuen Kunden das Schreiben ${was}, antwortet sie nach der Frist 503, Kunde und Nummer sind beide da oder beide nicht, und die naechste Anmeldung gelingt`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const app = await startRouterApp(
      makeOnboardRoutes({
        store: speicher,
        config: withConfigNamespaces({
          ...OHNE_EL_ZUGANG,
          provisioningEnabled: false,
          geoEnabled: false,
          provisioningCountry: "US",
          forceNumberCountry: "",
          maxNumbers: 50,
          maxNumbersPerTenant: 1,
        }),
        audit: () => {},
        provisioning: {},
        operatorAuth: operatorAuthPassThrough(),
      }),
    );
    t.after(app.close);
    const anmelden = (tenantId) => meldeAn(app.base, tenantId);
    const kennung = `t_frist_anmeldung_${was.split(" ").at(-1).toLowerCase()}`;
    haengtBei = haengt;
    freigaben.length = 0;
    t.after(haengenLoesen);
    t.mock.timers.enable({ apis: ["setTimeout"] });

    let antwort = null;
    const gescheitert = anmelden(kennung).then((ergebnis) => {
      antwort = ergebnis;
    });
    await bisHaengt(t);
    haengtBei = null;
    t.mock.timers.tick(POOL_GRENZEN.flushStatementTimeoutMs - 1);
    await runde();
    assert.equal(antwort, null, "vor Ablauf der Frist wartet die Anmeldung");

    t.mock.timers.tick(1);
    await gescheitert;
    assert.deepEqual(antwort, { status: 503, error: "persistence_failed" });
    assert.equal(freigaben.filter((meldung) => meldung !== null).length, 1, "die haengende Verbindung geht nicht in den Pool zurueck");
    const { rows: kunden } = await db.query("SELECT id FROM tenant WHERE id = $1", [kennung]);
    assert.equal(kunden.length, (await nummernIn(kennung)).length, "kein Kunde ohne Nummer und keine Nummer ohne Kunden");

    assert.equal((await anmelden(`${kennung}_naechster`)).status, 200);
    assert.deepEqual((await nummernIn(`${kennung}_naechster`)).map(({ status }) => status), ["provisioning"]);
  });
}
