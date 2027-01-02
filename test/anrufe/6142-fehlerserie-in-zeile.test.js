import assert from "node:assert/strict";
import { test } from "node:test";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { withFetch } = await import("../helpers.js");
const { CONVERSATION_IN_PROGRESS, ERROR_ENVELOPES } = await import("../fixtures/elevenlabs-conversations.js");
const speicherDb = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(speicherDb);
const speicher = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);
const { elevenlabsOutbound } = await import("../../src/elevenlabs/registry.ts");
const { beendeAnruf, erzeugeTexte, makeSpeicherTexteErzeugt } = await import("../../src/anrufe/eingang.ts");
const { offeneArbeitAbwarten } = await import("../../src/utils/eingang.ts");

const MANDANT_PRAEFIX = "t_fehlerserie_kunde";
let mandant = MANDANT_PRAEFIX;
let nummer = 0;
const ZIEL = "+4915112346142";
const ABSENDER = "+4930555006142";
const KONVERSATION = "conv_fehlerserie_6142";
const HTTP_OK = 200;
const HTTP_SERVER_ERROR = 500;
const ZEITGRENZE_MS = 120_000;

const NICHT_GEFUNDEN = {
  ok: false,
  status: ERROR_ENVELOPES.notFound.httpStatus,
  json: async () => ERROR_ENVELOPES.notFound.body,
};
const SERVERFEHLER = { ok: false, status: HTTP_SERVER_ERROR, json: async () => ({}) };
const LAEUFT = { ok: true, status: HTTP_OK, json: async () => CONVERSATION_IN_PROGRESS };

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const terminateAndBillCall = async ({ persistEnd, bill }) => {
  await persistEnd();
  await bill();
};

async function neueInstanz(db) {
  const pgStore = makePgStoreMitSperre(runnerFuer(db));
  await pgStore.init();
  const store = {
    ...pgStore,
    fortschreibeFehlerserie: speicher.fortschreibeFehlerserie,
    setzeAbfrageFrist: speicher.setzeAbfrageFrist,
    releaseOutboundReserve: async () => {},
    recordUsageEventBestaetigt: async () => {},
  };
  const el = elevenlabsOutbound().makeElevenLabsOutbound({
    texte: erzeugeTexte(makeSpeicherTexteErzeugt()),
    store,
    config: withConfigNamespaces({ elevenLabsOutbound: { apiKey: "test-key", apiBase: "https://el.test", resultPollMs: 5 } }),
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall,
    billThunk: () => () => {},
    finishCall: () => {},
  });
  return { store, el };
}

async function aufbau() {
  nummer += 1;
  mandant = `${MANDANT_PRAEFIX}_${nummer}`;
  const db = speicherDb;
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [mandant]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [mandant]);
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  const call = a.store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: mandant });
  call.elevenlabsConversationId = KONVERSATION;
  await a.store.persistCall(call.id);
  await a.store.markAnswered(call.id);
  await b.store.attachActiveCall(call.id);
  return { db, a, b, callId: call.id };
}

const statusDerZeile = async (db, callId) => {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [mandant]);
  const { rows } = await db.query(`SELECT status FROM call WHERE id = $1`, [callId]);
  return rows[0].status;
};

const abrufFuer = (callId) => async (instanz, antwort) => {
  await withFetch(
    async () => antwort,
    async () => {
      await instanz.el.abfrageDurchLauf(callId);
      await offeneArbeitAbwarten();
    },
  );
};

test("Fehlerserie in der Zeile: zwei permanente Fehler auf Instanz A, der dritte auf Instanz B beendet den Anruf", { timeout: ZEITGRENZE_MS }, async () => {
  const { db, a, b, callId } = await aufbau();
  const abruf = abrufFuer(callId);
  await abruf(a, NICHT_GEFUNDEN);
  await abruf(a, NICHT_GEFUNDEN);
  assert.equal(await statusDerZeile(db, callId), "active");
  await abruf(b, NICHT_GEFUNDEN);
  assert.equal(await statusDerZeile(db, callId), "failed");
});

const ZURUECKSETZER = [
  { name: "ein Abruf ohne Ergebnis, aber erfolgreich", dazwischen: LAEUFT },
  { name: "ein nicht-permanenter Fehler", dazwischen: SERVERFEHLER },
];

for (const fall of ZURUECKSETZER) {
  test(`Fehlerserie in der Zeile: ${fall.name} setzt den Zaehler auf 0, erst drei permanente Fehler danach beenden den Anruf`, { timeout: ZEITGRENZE_MS }, async () => {
    const { db, a, b, callId } = await aufbau();
    const abruf = abrufFuer(callId);
    await abruf(a, NICHT_GEFUNDEN);
    await abruf(a, NICHT_GEFUNDEN);
    await abruf(b, fall.dazwischen);
    await abruf(a, NICHT_GEFUNDEN);
    await abruf(b, NICHT_GEFUNDEN);
    assert.equal(await statusDerZeile(db, callId), "active");
    await abruf(a, NICHT_GEFUNDEN);
    assert.equal(await statusDerZeile(db, callId), "failed");
  });
}

test("Fehlerserie in der Zeile: schlaegt die Datenbank beim Zaehlen fehl, beenden auch vier permanente Fehler den Anruf nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, a, callId } = await aufbau();
  const abruf = abrufFuer(callId);
  const zaehlen = await stoereDatenbank(t, (text) => db.query(text), {
    tabelle: "call",
    bei: "UPDATE",
    wenn: "NEW.permanent_fehler_serie IS DISTINCT FROM OLD.permanent_fehler_serie",
  });
  for (let i = 0; i < 4; i += 1) await abruf(a, NICHT_GEFUNDEN);
  assert.equal(await statusDerZeile(db, callId), "active");
  assert.equal(await zaehlen.treffer(), 4, "gescheiterte Schreibversuche des Zaehlers");
});
