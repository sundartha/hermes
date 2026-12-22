import assert from "node:assert/strict";
import { test } from "node:test";

import { makePostgresAnrufkosten } from "../../src/store/anrufkosten-sql.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";


const KUNDE_A = "t_8322_k2_a";
const KUNDE_B = "t_8322_k2_b";
const ZIEL = "+4915112348322";
const LANGE_HER = "2000-01-01T00:00:00.000Z";
const WEIT_VORAUS = "2999-01-01T00:00:00.000Z";
const ZEHN_JAHRE = 3650;

const EINE_MINUTE_MS = 60_000;

function eineMinuteSpaeter() {
  steuereTestUhr({ art: "vorstellen", ms: EINE_MINUTE_MS });
}

async function ohneKontext(db) {
  await db.query("SELECT set_config('app.current_tenant', '', false)");
}

async function sichtbareAnrufeOhneKontext(db) {
  const { rows } = await db.query("SELECT count(*)::int AS zahl FROM call");
  return rows[0].zahl;
}

async function gebuchteSprachminuten(db, tenantId, callId) {
  await db.query("BEGIN");
  await db.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
  const { rows } = await db.query("SELECT count(*)::int AS zahl FROM usage_event WHERE call_id = $1", [callId]);
  await db.query("COMMIT");
  return rows[0].zahl;
}

async function kundeAnlegen(db, id) {
  await db.query("BEGIN");
  await db.query("SELECT set_config('app.current_tenant', $1, true)", [id]);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [id]);
  await db.query("COMMIT");
}

async function anrufAnlegen(store, tenantId, from) {
  const call = store.createCall({ direction: "outbound", from, to: ZIEL, goal: "Test 8322", tenantId, provider: "telnyx" });
  await store.persistCall(call.id);
  return call;
}

async function welt() {
  steuereTestUhr({ art: "anhalten" });
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) };
  await makePgStore(runner).init();
  await kundeAnlegen(db, KUNDE_A);
  await kundeAnlegen(db, KUNDE_B);
  const store = makePgStore(runner);
  await store.init();
  const anrufA = await anrufAnlegen(store, KUNDE_A, "+493055580001");
  const anrufB = await anrufAnlegen(store, KUNDE_B, "+493055580002");
  for (const call of [anrufA, anrufB]) {
    await store.markAnswered(call.id);
    eineMinuteSpaeter();
    await store.endCallRecord(call.id);
  }
  await ohneKontext(db);
  return { db, store, anrufkosten: makePostgresAnrufkosten(runner), anrufA, anrufB };
}

async function danach(w, weg) {
  await ohneKontext(w.db);
  const ergebnis = await weg();
  return { ergebnis, sichtbar: await sichtbareAnrufeOhneKontext(w.db) };
}

const KEIN_KONTEXT = "ohne Kontext darf nach dem Weg keine Anrufzeile sichtbar sein";

test("kundenkontext: die Gegenprobe sieht einen Kontext, der an der Verbindung hängen bleibt", async () => {
  const w = await welt();
  assert.equal(await sichtbareAnrufeOhneKontext(w.db), 0);
  await w.db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE_A]);
  assert.equal(await sichtbareAnrufeOhneKontext(w.db), 1);
});

test("kundenkontext: nach dem Zählen ausgehender Anrufe hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.countOutboundCallsSince(LANGE_HER, { tenantId: KUNDE_A }));
  assert.equal(ergebnis, 1);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Lesen des Gesprächsgedächtnisses hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  await w.store.updateSettings(KUNDE_A, { allowCallMemory: true });
  const { ergebnis, sichtbar } = await danach(w, () => w.store.counterpartyMemoryGelesen(KUNDE_A, ZIEL));
  assert.ok(Array.isArray(ergebnis));
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach einem Anrufende mit Buchung der Minuten hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const call = await anrufAnlegen(w.store, KUNDE_A, "+493055580003");
  await w.store.markAnswered(call.id);
  eineMinuteSpaeter();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.endCallRecord(call.id));
  assert.equal(ergebnis.status, "completed");
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
  assert.equal(await gebuchteSprachminuten(w.db, KUNDE_A, call.id), 1, "das Ende bucht die Sprachminute wie vorher");
});

test("kundenkontext: nach dem Anhängen und Löschen eines Transkripts hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const angehaengt = await danach(w, () => w.store.addTranscript(w.anrufA.id, "agent", "Guten Tag"));
  assert.equal(angehaengt.ergebnis.text, "Guten Tag");
  assert.equal(angehaengt.sichtbar, 0, KEIN_KONTEXT);
  const geloescht = await danach(w, () => w.store.purgeTranscript(w.anrufA.id));
  assert.equal(geloescht.sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Zählen und Ändern eines Anrufzählers hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const call = await anrufAnlegen(w.store, KUNDE_A, "+493055580004");
  const { ergebnis, sichtbar } = await danach(w, () => w.store.countNoSpeechTurn(call.id));
  assert.equal(ergebnis, 1);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Vermerk der Abrechnung hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.markBilled(w.anrufA.id));
  assert.ok(ergebnis.billedAt);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Zählen der Anrufe seit einem Zeitpunkt hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.zaehleAnrufeSeit(KUNDE_A, LANGE_HER));
  assert.equal(ergebnis, 1);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Export der Anrufe eines Kunden hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const alle = await danach(w, () => w.store.exportTenantDataGelesen(KUNDE_A));
  assert.deepEqual(alle.ergebnis.calls.map((call) => call.id), [w.anrufA.id]);
  assert.equal(alle.sichtbar, 0, KEIN_KONTEXT);
  const neueste = await danach(w, () => w.store.exportTenantDataGelesen(KUNDE_A, { anrufe: 5 }));
  assert.deepEqual(neueste.ergebnis.calls.map((call) => call.id), [w.anrufA.id]);
  assert.equal(neueste.sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Lesen der Anrufe aller Kunden für den Bericht hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.exportTenantDataGelesen(null, { bericht: true }));
  assert.deepEqual(ergebnis.calls.map((call) => call.id), [w.anrufA.id, w.anrufB.id]);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Lesen offener Sprachminuten hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.offeneSprachminuten(LANGE_HER));
  assert.deepEqual(ergebnis.map((offen) => offen.call.id), [w.anrufA.id, w.anrufB.id]);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach der Aufbewahrung hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.pruneOldData(ZEHN_JAHRE, ZEHN_JAHRE, ZEHN_JAHRE));
  assert.equal(ergebnis.calls, 0);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Lesen offener Anrufkosten hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const { ergebnis, sichtbar } = await danach(w, () =>
    w.anrufkosten.offeneAnrufe({ seitIso: LANGE_HER, bisIso: WEIT_VORAUS, reifBisIso: WEIT_VORAUS }),
  );
  assert.deepEqual(ergebnis.map((offen) => offen.id), [w.anrufA.id, w.anrufB.id]);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Ablegen und Prüfen der Anrufkosten hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const abgelegt = await danach(w, () =>
    w.anrufkosten.ablegen({ tenantId: KUNDE_A, callId: w.anrufA.id, elevenlabsMikroUsd: 0, geprueft: false, telnyxMinuten: 1, telnyxMikroUsd: 100 }),
  );
  assert.equal(abgelegt.sichtbar, 0, KEIN_KONTEXT);
  const geprueft = await danach(w, () => w.anrufkosten.elevenlabsGeprueft({ tenantId: KUNDE_A, callId: w.anrufA.id, elevenlabsMikroUsd: 5 }));
  assert.equal(geprueft.sichtbar, 0, KEIN_KONTEXT);
  const offen = await w.anrufkosten.offeneAnrufe({ seitIso: LANGE_HER, bisIso: WEIT_VORAUS, reifBisIso: WEIT_VORAUS });
  assert.deepEqual(offen.map((zeile) => zeile.id), [w.anrufB.id], "der geprüfte Anruf von A ist nicht mehr offen");
});

test("kundenkontext: nach Vormerken, Lesen und Ablegen einer KI-Antwort hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const antwort = {
    id: "ki_8322_k2", tenantId: KUNDE_A, callId: w.anrufA.id, zweck: "zusammenfassung", modell: "test-modell",
    eingabeTokens: 10, cacheSchreibTokens: 0, cacheLeseTokens: 0, ausgabeTokens: 5,
  };
  const vorgemerkt = await danach(w, () => w.anrufkosten.kiAntwortVormerken(antwort, "preis"));
  assert.equal(vorgemerkt.sichtbar, 0, KEIN_KONTEXT);
  const gelesen = await danach(w, () => w.anrufkosten.offeneKiAntworten());
  assert.deepEqual(gelesen.ergebnis.map((offen) => [offen.id, offen.tenantId, offen.grund]), [[antwort.id, KUNDE_A, "preis"]]);
  assert.equal(gelesen.sichtbar, 0, KEIN_KONTEXT);
  const abgelegt = await danach(w, () => w.anrufkosten.kiAntwortAblegen(antwort, 42));
  assert.equal(abgelegt.sichtbar, 0, KEIN_KONTEXT);
  assert.deepEqual(await w.anrufkosten.offeneKiAntworten(), [], "nach dem Ablegen ist die KI-Antwort nicht mehr offen");
});
