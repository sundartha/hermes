import { test } from "node:test";
import { mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, neueHermesDatenbank, starteHermesAufPglite, starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";
import { poolAufPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { config } from "../../src/config.ts";
import { pgSpeicherKonfiguration } from "./pg-start-umgebung.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";
import { healBootstrapStore } from "../../src/boot.js";
import { BOOTSTRAP_HEAL } from "../../src/konfiguration/boot-guard.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const BOOTSTRAP_ENV = Object.freeze({
  BOOTSTRAP_E164: "+15005550006",
  BOOTSTRAP_PROVIDER: "telnyx",
});

const E164_LOG_LEAK = /\+1500/;
const HEILUNG_NIMMT_ZWEITE_VERBINDUNG_UNTER_DER_STARTSPERRE = Object.freeze({ poolGeteilt: true });

test("leerer Store + gesetzte Deploy-Parameter: der Boot heilt sich selbst (kein preDeploy noetig)", async () => {
  const srv = await starteHermesAufPglite({ ...HEILUNG_NIMMT_ZWEITE_VERBINDUNG_UNTER_DER_STARTSPERRE, ownerNumber: null, env: BOOTSTRAP_ENV });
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

test("die Heilung laeuft genau einmal: ein zweiter Boot auf derselben Ablage schweigt", async () => {
  const first = await starteHermesAufPglite({ ...HEILUNG_NIMMT_ZWEITE_VERBINDUNG_UNTER_DER_STARTSPERRE, ownerNumber: null, env: BOOTSTRAP_ENV });
  const second = await first.neustart();
  try {
    const res = await abrufMitFrist(`${second.localUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.doesNotMatch(second.stdout, /\[bootstrap-heal\]/, "zweiter Boot darf nichts mehr tun");
  } finally {
    await second.stop();
  }
});

test("gelebter Store ohne aktive Nummer wird NICHT geheilt (Proliferations-Schutz)", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({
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

test("BOOTSTRAP_HEAL-Ausgaenge sind eine geschlossene, unveraenderliche Menge", () => {
  assert.deepEqual(Object.values(BOOTSTRAP_HEAL).sort(), [
    "blocked_params",
    "blocked_store_not_fresh",
    "heal",
    "not_needed",
  ]);
  assert.ok(Object.isFrozen(BOOTSTRAP_HEAL));
});

const CONFIG = Object.freeze({
  ...config,
  provisioning: { ...config.provisioning, bootstrapE164: BOOTSTRAP_ENV.BOOTSTRAP_E164, bootstrapProvider: BOOTSTRAP_ENV.BOOTSTRAP_PROVIDER },
});

const db = await neueHermesDatenbank();
let vorAbfrage = () => {};
Object.assign(config.store, pgSpeicherKonfiguration("postgres://bootstrap-heal.invalid/hermes"));
poolAufPglite({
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
  mock.timers.reset();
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

const TAKT_MS = 100;
const FRIST_MS = 30_000;

function wartespeicher({ uebersprungen, nummernAbAufruf }) {
  const stand = { abfragen: 0, wartet: false, gewartetMs: null };
  let start = null;
  const store = {
    ...speicher,
    mitStartSperre: async () => {
      mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_700_000_000_000 });
      start = Date.now();
      stand.wartet = true;
      return { uebersprungen, ergebnis: false };
    },
    nummernVorhanden: async () => {
      stand.abfragen += 1;
      return stand.abfragen >= nummernAbAufruf;
    },
  };
  const warteEnde = () => {
    stand.gewartetMs = Date.now() - start;
  };
  return { store, stand, warteEnde };
}

async function laufMitWarteuhr({ store, stand, warteEnde }) {
  let fertig = false;
  const lauf = healBootstrapStore({ config: CONFIG, store, messaging: null }).finally(() => {
    warteEnde();
    fertig = true;
  });
  while (!fertig) {
    await new Promise((weiter) => setImmediate(weiter));
    if (stand.wartet && !fertig) mock.timers.tick(TAKT_MS);
  }
  return lauf;
}

const WARTEFAELLE = [
  ["Sperre belegt, Nummer nie da: der Start wartet genau bis zur Frist", { uebersprungen: true, nummernAbAufruf: Infinity }, { abfragen: FRIST_MS / TAKT_MS + 1, gewartetMs: FRIST_MS }],
  ["Sperre belegt, Nummer erscheint beim dritten Blick: der Start wartet nur bis dahin", { uebersprungen: true, nummernAbAufruf: 3 }, { abfragen: 3, gewartetMs: 2 * TAKT_MS }],
  ["Sperre belegt, Nummer schon beim ersten Blick da: kein Warten", { uebersprungen: true, nummernAbAufruf: 1 }, { abfragen: 1, gewartetMs: 0 }],
  ["Sperre frei, Nummer schon von der anderen Instanz angelegt: keine Abfrage, kein Warten", { uebersprungen: false, nummernAbAufruf: Infinity }, { abfragen: 0, gewartetMs: 0 }],
];

for (const [name, lage, erwartet] of WARTEFAELLE) {
  test(name, async () => {
    const aufbau = wartespeicher(lage);
    assert.equal(await laufMitWarteuhr(aufbau), BOOTSTRAP_HEAL.NOT_NEEDED);
    const { abfragen, gewartetMs } = aufbau.stand;
    assert.deepEqual({ abfragen, gewartetMs }, erwartet);
  });
}
