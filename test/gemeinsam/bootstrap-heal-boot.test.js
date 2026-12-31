import { EventEmitter, once } from "node:events";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, neueHermesDatenbank, starteHermesAufTestdatenbank, starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";
import { poolAufTestdatenbank } from "../abrechnung/server-mit-testdatenbank.js";
import { config } from "../../src/config.ts";
import { pgSpeicherKonfiguration } from "./pg-start-umgebung.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";
import { healBootstrapStore } from "../../src/boot.js";
import { BOOTSTRAP_HEAL } from "../../src/konfiguration/boot-guard.ts";
import { START_ROUTINE, START_SPERRE_NAMENSRAUM } from "../../src/begriffe/speicher.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const BOOTSTRAP_ENV = Object.freeze({
  BOOTSTRAP_E164: "+15005550006",
  BOOTSTRAP_PROVIDER: "telnyx",
});

const E164_LOG_LEAK = /\+1500/;

test("leerer Store + gesetzte Deploy-Parameter: der Boot heilt sich selbst (kein preDeploy noetig)", async () => {
  const srv = await starteHermesAufTestdatenbank({ ownerNumber: null, env: BOOTSTRAP_ENV });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200, "nach der Heilung muss der Dienst normal laufen");
    assert.match(srv.stdout, /\[bootstrap-heal\] Leerer Store .* geheilt/);
    assert.match(srv.stdout, /\[audit\] bootstrap_store_geheilt/);
    assert.doesNotMatch(srv.stdout, E164_LOG_LEAK, "die Bootstrap-Nummer darf nie im Log stehen");
    const { rows } = await srv.sql("SELECT tenant_id, e164, status FROM number", []);
    assert.deepEqual(rows, [{ tenant_id: BOOTSTRAP_TENANT_ID, e164: BOOTSTRAP_ENV.BOOTSTRAP_E164, status: "active" }], "genau eine Betreibernummer");
  } finally {
    await srv.stop();
  }
});

test("gelebter Store ohne aktive Nummer wird NICHT geheilt (Proliferations-Schutz)", async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({
    seed: seedState({ calls: [seedCall()] }),
    ownerNumber: null,
    env: BOOTSTRAP_ENV,
  });
  assert.equal(code, 1, `erwartet exit 1, Output:\n${output}`);
  assert.match(output, /Proliferations-Schutz/);
  assert.match(output, /Keine aktive Nummer im Store/, "der Bestands-Refusal bleibt die Exit-Stelle");
  assert.doesNotMatch(output, /geheilt/);
  assert.doesNotMatch(output, /Gateway laeuft/, "darf NICHT gestartet sein");
});

const CONFIG = Object.freeze({
  ...config,
  provisioning: { ...config.provisioning, bootstrapE164: BOOTSTRAP_ENV.BOOTSTRAP_E164, bootstrapProvider: BOOTSTRAP_ENV.BOOTSTRAP_PROVIDER },
});

const db = await neueHermesDatenbank();
let vorAbfrage = () => {};
Object.assign(config.store, pgSpeicherKonfiguration("postgres://bootstrap-heal.invalid/hermes"));
poolAufTestdatenbank({
  query: async (text, werte) => {
    vorAbfrage();
    return db.query(text, werte);
  },
  exec: async (sql) => {
    vorAbfrage();
    return db.exec(sql);
  },
}, { exklusiv: false });
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);

afterEach(async () => {
  vorAbfrage = () => {};
  await db.exec("DELETE FROM call; DELETE FROM number;");
  await db.query("DELETE FROM tenant WHERE id <> $1", [BOOTSTRAP_TENANT_ID]);
});

const FREMDER_KUNDE = "t_andere_instanz";
const KUNDE_SQL = "INSERT INTO tenant (id, status) VALUES ($1, 'active')";
const NUMMER_SQL = "INSERT INTO number (id, tenant_id, e164, provider, status, country) VALUES ('num_bestand', $1, $2, 'telnyx', $3, 'US')";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
  VALUES ('call_bestand', $1, 'tok_bestand', 'inbound', 'completed', now()::text)`;

const nummernInDerDatenbank = async () => (await db.query("SELECT id, status FROM number ORDER BY id")).rows;

const BESTAENDE_OHNE_AKTIVE_NUMMER = [
  ["einen fremden Kunden", [[KUNDE_SQL, [FREMDER_KUNDE]]], []],
  ["eine nicht aktive Nummer des Betreibers", [[NUMMER_SQL, [BOOTSTRAP_TENANT_ID, null, "failed"]]], [{ id: "num_bestand", status: "failed" }]],
  ["einen Anruf des Betreibers", [[ANRUF_SQL, [BOOTSTRAP_TENANT_ID]]], []],
];

for (const [bestand, zeilen, nummern] of BESTAENDE_OHNE_AKTIVE_NUMMER) {
  test(`Die Datenbank hat keine aktive Nummer, aber ${bestand}: der Start legt keine Betreibernummer an`, async () => {
    for (const [sql, werte] of zeilen) await db.query(sql, werte);

    const entscheidung = await healBootstrapStore({ config: CONFIG, store: speicher, messaging: null });

    assert.equal(entscheidung, BOOTSTRAP_HEAL.BLOCKED_STORE_NOT_FRESH);
    assert.deepEqual(await nummernInDerDatenbank(), nummern);
  });
}

test("Ein anderer Kunde hat eine aktive Nummer: keine Heilung noetig, der Start legt keine Betreibernummer an", async () => {
  await db.query(KUNDE_SQL, [FREMDER_KUNDE]);
  await db.query(NUMMER_SQL, [FREMDER_KUNDE, "+15005550007", "active"]);

  const entscheidung = await healBootstrapStore({ config: CONFIG, store: speicher, messaging: null });

  assert.equal(entscheidung, BOOTSTRAP_HEAL.NOT_NEEDED);
  assert.deepEqual(await nummernInDerDatenbank(), [{ id: "num_bestand", status: "active" }]);
});

test("Faellt eine beliebige Datenbankabfrage vor der Entscheidung aus, wirft der Start und legt keine Betreibernummer an", async () => {
  await db.query(ANRUF_SQL, [BOOTSTRAP_TENANT_ID]);
  let abfragen = 0;
  let ausfallBei = 0;
  vorAbfrage = () => {
    abfragen += 1;
    if (abfragen === ausfallBei) throw new Error("boot-lesen-ausgefallen");
  };
  const starten = () => healBootstrapStore({ config: CONFIG, store: speicher, messaging: null });
  assert.equal(await starten(), BOOTSTRAP_HEAL.BLOCKED_STORE_NOT_FRESH);
  const alle = abfragen;
  assert.ok(alle > 0, "Ausgangslage: die Entscheidung fragt die Datenbank");

  for (ausfallBei = 1; ausfallBei <= alle; ausfallBei += 1) {
    abfragen = 0;
    await assert.rejects(starten(), /boot-lesen-ausgefallen/, `Ausfall der Abfrage ${ausfallBei} von ${alle}`);
  }

  assert.deepEqual(await nummernInDerDatenbank(), []);
});

const FRIST_MS = 30_000;
const BLICKE_WAEHREND_DES_WARTENS = 3;
const STARTSPERRE = [START_SPERRE_NAMENSRAUM, START_ROUTINE.HEILUNG];

async function andereInstanzHaeltDieStartsperre(t) {
  const andere = new pg.Client({ connectionString: await db.adresse() });
  await andere.connect();
  t.after(() => andere.end());
  await andere.query("SELECT pg_advisory_lock($1, $2)", STARTSPERRE);
}

function starteNeben() {
  const blicke = new EventEmitter();
  const store = {
    ...speicher,
    nummernVorhanden: async () => {
      const vorhanden = await speicher.nummernVorhanden();
      blicke.emit("nachgesehen");
      return vorhanden;
    },
  };
  const start = healBootstrapStore({ config: CONFIG, store, messaging: null });
  const wartetWeiter = async () => {
    for (let blick = 0; blick < BLICKE_WAEHREND_DES_WARTENS; blick += 1) await once(blicke, "nachgesehen");
    return "wartet";
  };
  return { stand: () => Promise.race([start.then(() => "startet"), wartetWeiter()]) };
}

test("Eine andere Instanz richtet gerade die Betreibernummer ein, und sie kommt nie: der Start wartet 30 Sekunden darauf, geht dann weiter und legt selbst keine an", { timeout: 30_000 }, async (t) => {
  await andereInstanzHaeltDieStartsperre(t);
  steuereTestUhr({ art: "anhalten" });
  const { stand } = starteNeben();

  assert.equal(await stand(), "wartet");
  steuereTestUhr({ art: "vorstellen", ms: FRIST_MS - 1 });
  assert.equal(await stand(), "wartet", "nach 29.999 ms");
  steuereTestUhr({ art: "vorstellen", ms: 1 });
  assert.equal(await stand(), "startet", "nach 30.000 ms");
  assert.deepEqual(await nummernInDerDatenbank(), []);
});

test("Eine andere Instanz richtet gerade die Betreibernummer ein: sobald die Nummer da ist, geht der Start weiter, ohne die Frist abzuwarten", { timeout: 30_000 }, async (t) => {
  await andereInstanzHaeltDieStartsperre(t);
  steuereTestUhr({ art: "anhalten" });
  const { stand } = starteNeben();

  assert.equal(await stand(), "wartet");
  await db.query(NUMMER_SQL, [BOOTSTRAP_TENANT_ID, BOOTSTRAP_ENV.BOOTSTRAP_E164, "active"]);
  assert.equal(await stand(), "startet");
  assert.deepEqual(await nummernInDerDatenbank(), [{ id: "num_bestand", status: "active" }]);
});
