import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { SYSTEM_LESER } from "../gemeinsam/system-leser.js";
import { warteBis } from "../pg-helpers.js";
import { ANRUFZEILE_LESEN_SQL, alsKunde, datenbankMitKunde, gespeicherterAnruf, instanzAuf, neuerAnruf, schranke } from "../helpers/anruf-lesen-speicher.js";

const KUNDE = "t_7859_fristen";
const ZUGRIFFSFRIST_MS = 5000;
const KURZE_ZUGRIFFSFRIST_MS = 1000;
const FRISTEN_SQL = "SELECT current_setting('statement_timeout') AS anweisung, current_setting('lock_timeout') AS sperre, current_setting('role') AS rolle";
const SITZUNG_SETZEN_SQL = "SELECT set_config('statement_timeout', $1, false), set_config('lock_timeout', $2, false)";
const SITZUNG_VORHER = { anweisung: "20s", sperre: "7s" };

function mitZugriffsfrist(t, ms) {
  const vorher = { ...config.store };
  Object.assign(config.store, { webhookZustellungZugriffFristMs: ms });
  t.after(() => Object.assign(config.store, vorher));
}

async function sitzungsfristen(db) {
  const [zeile] = (await db.query(FRISTEN_SQL)).rows;
  return { anweisung: zeile.anweisung, sperre: zeile.sperre };
}

async function rolleDerSitzung(db) {
  const [zeile] = (await db.query(FRISTEN_SQL)).rows;
  return zeile.rolle;
}

function merkeFristenBeimNachschlagen(db) {
  const fristen = [];
  const vorAnweisung = async (text) => {
    if (/\bFROM call\b/.test(text) && (await rolleDerSitzung(db)) === SYSTEM_LESER) fristen.push(await sitzungsfristen(db));
  };
  return { fristen, vorAnweisung };
}

async function bekannteSitzungsfristen(db) {
  await db.query(SITZUNG_SETZEN_SQL, [SITZUNG_VORHER.anweisung, SITZUNG_VORHER.sperre]);
}

async function transkriptZeilen(db, callId) {
  await alsKunde(db, KUNDE);
  return (await db.query("SELECT text FROM transcript_segment WHERE call_id = $1", [callId])).rows.length;
}

test("Fristen K1: waehrend leseCall die Anrufzeile liest, stehen Anweisungs- und Sperrfrist der Sitzung auf 0,8 der Zugriffsfrist von 5000 ms, also 4s", async (t) => {
  mitZugriffsfrist(t, ZUGRIFFSFRIST_MS);
  const db = await datenbankMitKunde(KUNDE);
  const { store, verbindung } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(store, KUNDE);
  const beimLesen = [];
  verbindung.vorAnweisung = async (text) => {
    if (text === ANRUFZEILE_LESEN_SQL) beimLesen.push(await sitzungsfristen(db));
  };
  assert.equal((await store.leseCall(callId))?.id, callId);
  assert.deepEqual(beimLesen, [{ anweisung: "4s", sperre: "4s" }], "beim Lesen der Anrufzeile gilt die Lesefrist 0,8 x 5000 ms = 4s fuer Anweisung und Sperre");
});

test("Fristen K1: waehrend leseCall nachschlaegt, zu welchem Kunden der Anruf gehoert, bricht die Datenbank nach 4s ab (0,8 der Zugriffsfrist von 5000 ms), statt die Verbindung weiter zu belegen", async (t) => {
  mitZugriffsfrist(t, ZUGRIFFSFRIST_MS);
  const db = await datenbankMitKunde(KUNDE);
  const { store, verbindung } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(store, KUNDE);
  await bekannteSitzungsfristen(db);
  const { fristen, vorAnweisung } = merkeFristenBeimNachschlagen(db);
  Object.assign(verbindung, { vorAnweisung });
  assert.equal((await store.leseCall(callId))?.id, callId);
  assert.deepEqual(fristen, [{ anweisung: "4s", sperre: "4s" }], "beim Nachschlagen des Kunden gilt die Lesefrist 0,8 x 5000 ms = 4s fuer Anweisung und Sperre");
});

test("Speichert Hermes etwas zu einem Anruf, bricht die Datenbank schon die Suche nach dessen Kunden nach 5s ab, wie das Speichern selbst", async () => {
  const db = await datenbankMitKunde(KUNDE);
  const { store, verbindung } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(store, KUNDE);
  await bekannteSitzungsfristen(db);
  const { fristen, vorAnweisung } = merkeFristenBeimNachschlagen(db);
  Object.assign(verbindung, { vorAnweisung });
  await store.recordFailureReason(callId, "busy");
  assert.deepEqual(fristen, [{ anweisung: "5s", sperre: "5s" }], "Fristen der Suche nach dem Kunden");
  assert.deepEqual(await sitzungsfristen(db), SITZUNG_VORHER, "Fristen der Sitzung danach");
});

async function sitzungsstand(db) {
  return { ...(await sitzungsfristen(db)), rolle: await rolleDerSitzung(db) };
}

test("Findet die Suche nach dem Kunden keinen Anruf, hat die Verbindung danach wieder ihre alten Fristen und ihre alte Rolle", async () => {
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  await bekannteSitzungsfristen(db);
  const vorher = await sitzungsstand(db);
  assert.equal(await store.leseCall("call_gibt_es_nicht"), null);
  assert.deepEqual(await sitzungsstand(db), vorher);
});

test("Scheitert die Suche nach dem Kunden, hat die Verbindung danach wieder ihre alten Fristen und ihre alte Rolle", async (t) => {
  t.mock.method(console, "error", () => {});
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  await bekannteSitzungsfristen(db);
  const vorher = await sitzungsstand(db);
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), sucheUeberAlleKunden("call"));
  await assert.rejects(store.leseCall("call_gibt_es_nicht"), { message: stoerung.meldung });
  assert.deepEqual(await sitzungsstand(db), vorher);
  await stoerung.beheben();
});

test("Fristen K1: fragt ein Kunde nach seinem Anruf, bricht die Datenbank jedes Lesen des Anrufs nach 4s ab (0,8 der Zugriffsfrist von 5000 ms), und danach gelten wieder die Fristen der Sitzung", async (t) => {
  mitZugriffsfrist(t, ZUGRIFFSFRIST_MS);
  const db = await datenbankMitKunde(KUNDE);
  const { store, verbindung } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(store, KUNDE);
  await bekannteSitzungsfristen(db);
  const beimLesen = [];
  verbindung.vorAnweisung = async (text) => {
    if (/\bFROM call\b/.test(text)) beimLesen.push(await sitzungsfristen(db));
  };
  assert.equal((await store.leseCall(callId, { mandant: KUNDE }))?.id, callId);
  verbindung.vorAnweisung = async () => {};
  assert.deepEqual(beimLesen, [{ anweisung: "4s", sperre: "4s" }], "Fristen beim Lesen des Anrufs");
  assert.deepEqual(await sitzungsfristen(db), SITZUNG_VORHER, "Fristen der Sitzung danach");
});

for (const { fall, optionen, transaktionen } of [
  { fall: "Sucht Hermes zu einem Anruf erst den Kunden und liest ihn dann", optionen: undefined, transaktionen: 2 },
  { fall: "Liest Hermes den Anruf eines bekannten Kunden", optionen: { mandant: KUNDE }, transaktionen: 1 },
])
  test(`${fall}, gilt fuer eine fremde Abfrage vor jeder Transaktion auf derselben Verbindung deren normale Frist`, async (t) => {
    mitZugriffsfrist(t, ZUGRIFFSFRIST_MS);
    const db = await datenbankMitKunde(KUNDE);
    const { store, verbindung } = await instanzAuf(db);
    const callId = await gespeicherterAnruf(store, KUNDE);
    await bekannteSitzungsfristen(db);
    const fremdeAbfragen = [];
    verbindung.vorAnweisung = async (text) => {
      if (/^\s*BEGIN\b/i.test(text)) fremdeAbfragen.push(await sitzungsfristen(db));
    };
    assert.equal((await store.leseCall(callId, optionen))?.id, callId);
    assert.deepEqual(fremdeAbfragen, Array(transaktionen).fill(SITZUNG_VORHER), "Fristen einer fremden Abfrage vor jeder Transaktion des Lesens");
  });

test("Fristen K2: nach einem erfolgreichen leseCall stehen die Fristen der Sitzung wieder auf ihren Werten von vorher", async (t) => {
  mitZugriffsfrist(t, ZUGRIFFSFRIST_MS);
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(store, KUNDE);
  await bekannteSitzungsfristen(db);
  assert.equal((await store.leseCall(callId))?.id, callId);
  assert.deepEqual(await sitzungsfristen(db), SITZUNG_VORHER, "leseCall stellt statement_timeout 20s und lock_timeout 7s der Sitzung wieder her");
});

test("Fristen K2: endet das Lesen der Anrufzeile mit einem Fehler, lehnt leseCall damit ab und die Fristen der Sitzung stehen wieder auf ihren Werten von vorher", async (t) => {
  mitZugriffsfrist(t, ZUGRIFFSFRIST_MS);
  t.mock.method(console, "error", () => {});
  const db = await datenbankMitKunde(KUNDE);
  const { store, verbindung } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(store, KUNDE);
  await bekannteSitzungsfristen(db);
  const lesefehler = new Error("Anrufzeile nicht lesbar");
  verbindung.vorAnweisung = async (text) => {
    if (text === ANRUFZEILE_LESEN_SQL) throw lesefehler;
  };
  await assert.rejects(store.leseCall(callId), (fehler) => fehler === lesefehler);
  verbindung.vorAnweisung = async () => {};
  assert.deepEqual(await sitzungsfristen(db), SITZUNG_VORHER, "auch nach dem Fehler stehen statement_timeout 20s und lock_timeout 7s wieder in der Sitzung");
});

test("Fristen K4: purgeTranscript eines fremden Anrufs blockiert sich nicht an einer direkt danach eingereihten Aenderung derselben Zeile", async (t) => {
  mitZugriffsfrist(t, KURZE_ZUGRIFFSFRIST_MS);
  const db = await datenbankMitKunde(KUNDE);
  const { store: anleger } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(anleger, KUNDE);
  await anleger.addTranscript(callId, "agent", "Guten Tag");
  const { store: fremde } = await instanzAuf(db);
  const loeschen = fremde.purgeTranscript(callId);
  const aendern = fremde.recordFailureReason(callId, "besetzt");
  await assert.doesNotReject(loeschen, "das Loeschen des Transkripts wartet nicht auf die Aenderung, die hinter ihm in der Schreibschlange steht");
  await aendern;
  assert.equal(await transkriptZeilen(db, callId), 0);
});

test("Fristen K3: haengt das Schreiben der neuen Anrufzeile, lehnt leseCall nach der Zugriffsfrist mit dem Fristfehler ab", async (t) => {
  mitZugriffsfrist(t, ZUGRIFFSFRIST_MS);
  t.mock.method(console, "error", () => {});
  const db = await datenbankMitKunde(KUNDE);
  const { store, verbindung } = await instanzAuf(db);
  const anlegen = schranke((text) => text.includes("INSERT INTO call"));
  verbindung.vorAnweisung = (text) => anlegen.pruefe(text);
  const call = neuerAnruf(store, KUNDE);
  await warteBis(t, { quellen: [anlegen.halteliste] }, () => anlegen.zustand.gehalten > 0);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lesen = store.leseCall(call.id).then(
    () => "gelesen",
    (fehler) => fehler,
  );
  t.mock.timers.tick(ZUGRIFFSFRIST_MS);
  const ausgang = await Promise.race([lesen, new Promise((weiter) => setImmediate(weiter)).then(() => "wartet noch")]);
  t.mock.timers.reset();
  anlegen.oeffnen();
  await store.persistCall(call.id);
  assert.ok(ausgang instanceof Error, `leseCall lehnt nach ${ZUGRIFFSFRIST_MS} ms Zugriffsfrist ab, statt weiter zu warten (Ausgang: ${String(ausgang)})`);
  assert.equal(ausgang.message, "anruf: Lesefrist beim Anlegen abgelaufen");
  assert.equal(ausgang.frist, true);
});
