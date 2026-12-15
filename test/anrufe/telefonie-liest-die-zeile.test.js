import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/billing/kostenarten.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { makePostgresFristen, zustandsFunktionen } from "../../src/store.js";
import { makeCallFinish } from "../../src/telephony/call-finish.ts";
import { makeFristenLauf } from "../../src/telephony/fristen-lauf.ts";
import { BOOTSTRAP_TENANT_ID, makePgStoreMitSperre, makePgTestStore } from "../pg-helpers.js";

const ZIEL = "+4915112341111";
const ABSENDER = "+15005550006";
const ZUSAMMENFASSUNG = "Termin vereinbart";
const RESERVE_FAELLIG_SEIT = "2020-01-01T00:00:00.000Z";
const TAKT_MS = 15000;
const LIMIT_JE_MANDANT = 5;
const SCHLUESSEL_LESEN = "FROM anruf_schluessel WHERE call_id";

function gestoerterRunner(db, stoerung) {
  const client = {
    query: (text, params) => {
      if (stoerung.an && text.includes(SCHLUESSEL_LESEN)) return Promise.reject(new Error("anrufzeile-nicht-lesbar"));
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function frischGestarteteInstanz(db, stoerung = { an: false }) {
  const runner = gestoerterRunner(db, stoerung);
  const store = makePgStoreMitSperre(runner);
  const fristen = makePostgresFristen(runner);
  Object.assign(store, zustandsFunktionen(store), { faelligeFristen: fristen.faellige, setzeReserveFrist: fristen.setzeReserve });
  await store.init();
  return store;
}

async function beendeterElAnrufVonA() {
  const { store: a, db, runner } = await makePgTestStore();
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Termin", tenantId: BOOTSTRAP_TENANT_ID });
  Object.assign(call, { language: "de", costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI });
  await a.persistCall(call.id);
  await a.markAnswered(call.id);
  await a.addTranscript(call.id, "agent", "Hallo");
  await a.endCallRecord(call.id, "completed");
  return { db, runner, callId: call.id };
}

function abschlussAuf(store) {
  const zaehler = { buchungen: 0, zusammenfassungen: 0, bewertungen: 0 };
  const summarizeCall = async (call) => {
    zaehler.zusammenfassungen += 1;
    await store.setzeZusammenfassung(call.id, ZUSAMMENFASSUNG);
    return { summary: ZUSAMMENFASSUNG, actionItems: [] };
  };
  const bewerte = async () => {
    zaehler.bewertungen += 1;
    return { summary: ZUSAMMENFASSUNG, actionItems: [] };
  };
  const abschluss = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: true }, privacy: {} },
    metering: {
      recordVoiceMinuteMeter: () => {
        zaehler.buchungen += 1;
      },
      reconcileVoiceBudget: async () => {},
    },
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall,
    audit: () => {},
    metrics: { logCallCapacity: () => {} },
  });
  const finishCall = elevenlabsOutbound().mitAuftragsurteil({ finishCall: abschluss.finishCall, summarizeCall: bewerte });
  return { zaehler, finishCall, abschluss };
}

const meldungenZu = (store, callId) => store.load().notifications.filter((meldung) => meldung.callId === callId);

test("zwei Ende-Ausloeser eines beendeten ausgehenden EL-Anrufs mit jeweils frisch gelesenem Anruf: eine Buchung, eine Zusammenfassung, eine Bewertung, eine Meldung", async () => {
  const { db, callId } = await beendeterElAnrufVonA();
  const b = await frischGestarteteInstanz(db);
  const { zaehler, finishCall } = abschlussAuf(b);

  await finishCall(await b.leseCallUngebunden(callId));
  await finishCall(await b.leseCallUngebunden(callId));

  assert.equal(zaehler.buchungen, 1);
  assert.equal(zaehler.zusammenfassungen, 1);
  assert.equal(zaehler.bewertungen, 1, "der zweite Ausloeser desselben ausgehenden EL-Anrufs darf keine zweite Bewertung ausloesen");
  assert.equal(meldungenZu(b, callId).length, 1, "der zweite Ausloeser desselben Anrufs darf keine zweite Meldung schicken");
});

async function reserveFaelligAufFrischerInstanz(stoerung) {
  const { db, runner, callId } = await beendeterElAnrufVonA();
  await makePostgresFristen(runner).setzeReserve({ callId, tenantId: BOOTSTRAP_TENANT_ID, faelligAt: RESERVE_FAELLIG_SEIT });
  const b = await frischGestarteteInstanz(db, stoerung);
  const freigegeben = [];
  const lauf = makeFristenLauf({
    store: b,
    beende: async () => {},
    limitJeMandant: LIMIT_JE_MANDANT,
    leaseMs: TAKT_MS,
    reserve: { freigeben: async (anruf) => freigegeben.push(anruf) },
  });
  return { callId, freigegeben, lauf };
}

test("Neustart: der Reserve-Lauf einer frisch gestarteten Instanz gibt die Reserve mit dem aus der Zeile gelesenen Anruf frei", async () => {
  const { callId, freigegeben, lauf } = await reserveFaelligAufFrischerInstanz({ an: false });

  assert.deepEqual(await lauf.reserveTakt(), { beendet: 1, offen: 0, gelesen: true });

  assert.equal(freigegeben.length, 1);
  const [anruf] = freigegeben;
  assert.equal(anruf.id, callId);
  assert.equal(anruf.tenantId, BOOTSTRAP_TENANT_ID);
  assert.equal(anruf.status, "completed", "die Reserve wird mit dem gelesenen Anruf freigegeben, nicht nur mit Kennung und Mandant");
  assert.equal(anruf.to, ZIEL);
});

test("Lesefehler: ist die Anrufzeile nicht lesbar, gibt der Reserve-Lauf nichts frei, protokolliert und laesst die Frist offen", async (t) => {
  const stoerung = { an: false };
  const { callId, freigegeben, lauf } = await reserveFaelligAufFrischerInstanz(stoerung);
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.join(" ")));
  stoerung.an = true;

  const ergebnis = await lauf.reserveTakt();

  assert.deepEqual(freigegeben, [], "ein Lesefehler darf die Reserve nie nur mit Kennung und Mandant freigeben");
  assert.deepEqual(ergebnis, { beendet: 0, offen: 1, gelesen: true });
  assert.ok(
    zeilen.some((zeile) => zeile.startsWith(`[fristen] Reserve freigeben fehlgeschlagen: ${callId}`)),
    `erwartet eine Protokollzeile zum Lesefehler, bekommen: ${JSON.stringify(zeilen)}`,
  );
});

const ABGESCHLOSSENE_ANRUFE_HOECHSTENS_LAUT_PLAN = 10_000;
const UNBEKANNTER_ZUSTAND = "zustand-unbekannt";

async function abschlussNachWeiterenAnrufen(t, weitereAnrufe) {
  t.mock.method(console, "error", () => {});
  const { db, callId } = await beendeterElAnrufVonA();
  const b = await frischGestarteteInstanz(db);
  const { zaehler, abschluss } = abschlussAuf(b);
  const anrufA = await b.leseCallUngebunden(callId);
  await abschluss.finishCall(anrufA);
  for (let nummer = 0; nummer < weitereAnrufe; nummer += 1) {
    await abschluss.finishCall({ id: `weiterer-anruf-${nummer}`, status: UNBEKANNTER_ZUSTAND });
  }
  await abschluss.finishCall(anrufA);
  return { zaehler, meldungen: meldungenZu(b, callId).length };
}

test("Dedup-Obergrenze: nach 10 000 weiteren abgeschlossenen Kennungen ist der aelteste Anruf verdraengt und wird erneut abgeschlossen", async (t) => {
  const { meldungen } = await abschlussNachWeiterenAnrufen(t, ABGESCHLOSSENE_ANRUFE_HOECHSTENS_LAUT_PLAN);

  assert.equal(meldungen, 2, "ist die Menge mit 10 000 Kennungen voll, verdraengt die naechste den aeltesten Anruf, der dann erneut abgeschlossen wird");
});

test("Dedup-Obergrenze: nach nur 9 999 weiteren abgeschlossenen Kennungen schliesst ein erneuter Ausloeser denselben Anruf nicht noch einmal ab", async (t) => {
  const { meldungen } = await abschlussNachWeiterenAnrufen(t, ABGESCHLOSSENE_ANRUFE_HOECHSTENS_LAUT_PLAN - 1);

  assert.equal(meldungen, 1, "solange die Menge die Obergrenze von 10 000 nicht erreicht, bleibt jeder abgeschlossene Anruf gemerkt");
});
