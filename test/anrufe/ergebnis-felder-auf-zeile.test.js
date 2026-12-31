import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { DOMESTIC_TEST_NUMBER, seedState, seedLaufenderAnruf } from "../helpers.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const MODELL_URTEIL = {
  summary: "Termin am Dienstag vereinbart.",
  reached: "person",
  counterparty_answer: null,
  next_steps: [],
};

const modellServer = http.createServer((anfrage, antwort) => {
  anfrage.resume();
  anfrage.on("end", () => {
    antwort.setHeader("content-type", "application/json");
    antwort.end(JSON.stringify({
      id: "msg_6759_ergebnis",
      type: "message",
      role: "assistant",
      model: "claude-haiku-4-5",
      content: [{ type: "text", text: JSON.stringify(MODELL_URTEIL) }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 20, output_tokens: 30 },
    }));
  });
});
await new Promise((bereit) => modellServer.listen(0, "127.0.0.1", bereit));
after(() => new Promise((zu) => modellServer.close(zu)));

const KUNDE = "t_6759_ergebnis_kunde";
const ENDE = "2026-12-08T10:00:00.000Z";
const BESTAETIGT_UM = "2026-12-08T09:58:00.000Z";
const UNBEKANNTE_KENNUNG = "call_6759_unbekannt";
const SPALTEN = `summary, objective_achieved, result, appointment_date, appointment_time, amount, currency,
  callee_confirmed_timezone, callee_confirmed_timezone_origin, callee_confirmed_timezone_at`;

const LEER = {
  summary: null,
  objective_achieved: null,
  result: null,
  appointment_date: null,
  appointment_time: null,
  amount: null,
  currency: null,
  callee_confirmed_timezone: null,
  callee_confirmed_timezone_origin: null,
  callee_confirmed_timezone_at: null,
};

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function mitAnruf() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555006759", to: "+4915112346759", goal: "Termin vereinbaren", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  return { db, a, callId: call.id };
}

async function zeileVon(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query(`SELECT ${SPALTEN} FROM call WHERE id = $1`, [callId]);
  return rows[0];
}

async function zeilenZahl(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query(`SELECT count(*)::int AS anzahl FROM call WHERE id = $1`, [callId]);
  return rows[0].anzahl;
}

async function statusVon(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query(`SELECT status FROM call WHERE id = $1`, [callId]);
  return rows[0].status;
}

async function loescheZeile(db, callId) {
  await setzeKontext(db, KUNDE);
  await db.query(`DELETE FROM call WHERE id = $1`, [callId]);
}

function hatSchreiber(store, name) {
  assert.equal(typeof store[name], "function", `der Speicher hat den Schreiber ${name}`);
}

async function fehlerVon(schreiben) {
  try {
    await schreiben();
    return null;
  } catch (fehler) {
    return fehler;
  }
}

function traegtWerte(anruf, eigenschaften, meldung) {
  assert.ok(anruf, meldung);
  for (const [eigenschaft, wert] of Object.entries(eigenschaften)) assert.deepEqual(anruf[eigenschaft], wert, `${meldung}: ${eigenschaft}`);
}

function felderVon(anruf, eigenschaften) {
  return Object.fromEntries(["id", "tenantId", ...Object.keys(eigenschaften)].map((eigenschaft) => [eigenschaft, anruf?.[eigenschaft]]));
}

function traegtKeinenWert(anruf, eigenschaften, meldung) {
  for (const eigenschaft of Object.keys(eigenschaften)) assert.equal(anruf[eigenschaft] ?? null, null, `${meldung}: ${eigenschaft}`);
}

const SCHREIBER = [
  {
    name: "recordProviderCallResult",
    schreibe: (store, id) => store.recordProviderCallResult(id, { summary: "[laughs] Termin steht." }),
    erwartet: { summary: "Termin steht." },
    eigenschaften: { summary: "Termin steht." },
  },
  {
    name: "recordProviderCollectedFields",
    schreibe: (store, id) => store.recordProviderCollectedFields(id, { appointmentDate: "2026-12-15", appointmentTime: "10:30", amount: "49.90", currency: "EUR" }),
    erwartet: { appointment_date: "2026-12-15", appointment_time: "10:30", amount: "49.90", currency: "EUR" },
    eigenschaften: { appointmentDate: "2026-12-15", appointmentTime: "10:30", amount: "49.90", currency: "EUR" },
  },
  {
    name: "recordCalleeConfirmedTimezone",
    schreibe: (store, id) => store.recordCalleeConfirmedTimezone(id, { timezone: "Europe/Vienna", origin: "elevenlabs_data_collection", confirmedAt: BESTAETIGT_UM }),
    erwartet: { callee_confirmed_timezone: "Europe/Vienna", callee_confirmed_timezone_origin: "elevenlabs_data_collection", callee_confirmed_timezone_at: BESTAETIGT_UM },
    eigenschaften: { calleeConfirmedTimezone: "Europe/Vienna", calleeConfirmedTimezoneOrigin: "elevenlabs_data_collection", calleeConfirmedTimezoneAt: BESTAETIGT_UM },
  },
];

const SPERRE_SQL = `CREATE FUNCTION ergebnis_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'ergebnis gesperrt'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER ergebnis_gesperrt BEFORE UPDATE ON call FOR EACH ROW
  WHEN (NEW.summary IS DISTINCT FROM OLD.summary OR NEW.objective_achieved IS DISTINCT FROM OLD.objective_achieved
    OR NEW.result IS DISTINCT FROM OLD.result OR NEW.appointment_date IS DISTINCT FROM OLD.appointment_date
    OR NEW.appointment_time IS DISTINCT FROM OLD.appointment_time OR NEW.amount IS DISTINCT FROM OLD.amount
    OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.callee_confirmed_timezone IS DISTINCT FROM OLD.callee_confirmed_timezone
    OR NEW.callee_confirmed_timezone_origin IS DISTINCT FROM OLD.callee_confirmed_timezone_origin
    OR NEW.callee_confirmed_timezone_at IS DISTINCT FROM OLD.callee_confirmed_timezone_at)
  EXECUTE FUNCTION ergebnis_gesperrt()`;
const SPERRE_AUFHEBEN_SQL = `DROP TRIGGER ergebnis_gesperrt ON call`;

for (const { name, schreibe, erwartet, eigenschaften } of SCHREIBER) {
  test(`6759 K1: ${name}: A schreibt, A liefert seinen Anruf mit dem Wert, und B schreibt danach etwas anderes an diesem Anruf, die Zeile behaelt den Wert von A`, async () => {
    const { db, a, callId } = await mitAnruf();
    hatSchreiber(a, name);
    const b = await neueInstanz(db);
    await b.attachActiveCall(callId);
    const geliefert = await schreibe(a, callId);
    const gelesen = await a.leseCall(callId);
    assert.deepEqual(felderVon(geliefert, eigenschaften), felderVon(gelesen, eigenschaften), `${name} liefert der schreibenden Instanz ihren Anruf mit den Werten der Zeile`);
    traegtWerte(geliefert, eigenschaften, `${name} liefert den Anruf mit dem geschriebenen Wert`);
    traegtWerte(gelesen, eigenschaften, `nach ${name} liest A den Wert an seinem Anruf`);
    await b.recordCostProfile(callId, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
    assert.deepEqual(await zeileVon(db, callId), { ...LEER, ...erwartet }, `das naechste Schreiben von B ueberschreibt ${name} von A nicht`);
  });

  test(`6759 K1: ${name}: eine Instanz ohne Kopie des Anrufs schreibt den Wert auf die Zeile und liefert den Anruf mit dem Wert`, async () => {
    const { db, callId } = await mitAnruf();
    const b = await neueInstanz(db);
    hatSchreiber(b, name);
    const geliefert = await schreibe(b, callId);
    assert.deepEqual(await zeileVon(db, callId), { ...LEER, ...erwartet }, `${name} einer Instanz ohne Kopie steht danach auf der Zeile`);
    traegtWerte(geliefert, eigenschaften, `${name} einer Instanz ohne Kopie liefert den Anruf aus der Zeile mit dem Wert`);
    assert.equal(geliefert.id, callId);
  });

  test(`6759 K6: ${name}: lehnt die Datenbank das Schreiben ab, bekommt der Aufrufer den Fehler, Zeile und Anruf bleiben ohne Wert und der Anruf endet trotzdem`, async () => {
    const { db, a, callId } = await mitAnruf();
    hatSchreiber(a, name);
    await db.exec(SPERRE_SQL);
    const fehler = await fehlerVon(() => schreibe(a, callId));
    assert.match(String(fehler?.message), /ergebnis gesperrt/, `${name} meldet die Ablehnung der Datenbank an den Aufrufer`);
    assert.deepEqual(await zeileVon(db, callId), LEER);
    traegtKeinenWert(await a.leseCall(callId), eigenschaften, `nach dem abgelehnten ${name} traegt der Anruf von A den Wert nicht`);
    await a.setCallEndedAt(callId, "completed", ENDE);
    assert.equal(await statusVon(db, callId), "completed", `nach dem abgelehnten ${name} endet der Anruf trotzdem`);
  });
}

const [{ schreibe: schreibeZusammenfassung }] = SCHREIBER;

test("6759 K6: ein abgelehntes Schreiben holt das nächste Schreiben am selben Anruf nicht nach", async () => {
  const { db, a, callId } = await mitAnruf();
  await db.exec(SPERRE_SQL);
  await fehlerVon(() => schreibeZusammenfassung(a, callId));
  await db.exec(SPERRE_AUFHEBEN_SQL);
  await a.recordCostProfile(callId, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
  assert.deepEqual(await zeileVon(db, callId), LEER, "das nächste Schreiben schreibt den abgelehnten Wert nicht");
});

test("6759 K1: ein Ergebnis zu einer unbekannten Kennung ändert nichts, der eigene laufende Anruf bleibt bewacht", async () => {
  const { db, a, callId } = await mitAnruf();
  const eigener = await a.leseCall(callId);
  assert.equal(await schreibeZusammenfassung(a, UNBEKANNTE_KENNUNG), null);
  assert.deepEqual(await a.leseCall(callId), eigener, "der eigene Anruf ist unverändert");
  assert.equal(a.anrufHierBewacht(callId), true, "der eigene Anruf bleibt bewacht");
  assert.deepEqual(await zeileVon(db, callId), LEER, "kein anderer Anruf bekommt den Wert");
  assert.equal(await zeilenZahl(db, UNBEKANNTE_KENNUNG), 0, "es entsteht keine neue Zeile");
});

test("6759 K3: ist die Zeile eines Anrufs gelöscht, legt ein spätes Ergebnis sie nicht wieder an, und der Anruf wird nicht mehr bewacht", async () => {
  const { db, a, callId } = await mitAnruf();
  await loescheZeile(db, callId);
  assert.equal(await schreibeZusammenfassung(a, callId), null);
  assert.equal(a.anrufHierBewacht(callId), false, "der gelöschte Anruf wird schon vor dem nächsten Schreiben nicht mehr bewacht");
  await a.recordCostProfile(callId, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
  assert.equal(await zeilenZahl(db, callId), 0, "auch das nächste Schreiben legt die Zeile nicht wieder an");
});

const ABSCHLUSS_ANRUF = "call_6759_abschluss";
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const BEANTWORTET_UM = "2026-12-08T09:55:00.000Z";
const ABSCHLUSS_ZEILE_SQL = "SELECT status, summary, result FROM call WHERE id = $1";

function beendeterAnrufMitGespraech() {
  return seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }],
    numbers: [{
      id: "num_6759_abschluss",
      e164: DOMESTIC_TEST_NUMBER.e164,
      tenantId: BOOTSTRAP_TENANT_ID,
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
    }],
    calls: [mitGespraech(seedLaufenderAnruf({
      id: ABSCHLUSS_ANRUF,
      direction: "outbound",
      provider: "telnyx",
      costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
      from: DOMESTIC_TEST_NUMBER.e164,
      goal: "Termin vereinbaren",
      transcript: [
        { role: "agent", text: "Passt Dienstag?", at: BEANTWORTET_UM },
        { role: "caller", text: "Ja, Dienstag 14 Uhr.", at: BEANTWORTET_UM },
      ],
    }))],
  });
}

test("6759 K6 / #8555: kann die Datenbank das Ergebnis eines Gesprächs nicht speichern, ist der Anruf trotzdem beendet, ohne Zusammenfassung und ohne halbes Ergebnis", { timeout: ZEITGRENZE_MS }, async (t) => {
  const seed = beendeterAnrufMitGespraech();
  const gespraeche = await starteFertigeGespraeche(seed.calls);
  t.after(() => gespraeche.close());
  const srv = await starteHermesAufTestdatenbank({
    env: { ...gespraeche.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${modellServer.address().port}` },
    seed,
  });
  try {
    const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "call", bei: "UPDATE", wenn: "NEW.summary IS DISTINCT FROM OLD.summary" });
    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${ABSCHLUSS_ANRUF}`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "completed" }),
    });
    assert.equal(antwort.status, HTTP_OK);
    await srv.warteBis(t, async () => (await stoerung.treffer()) > 0);
    await srv.hintergrund.abwarten();
    const { rows: [zeile] } = await srv.sql(ABSCHLUSS_ZEILE_SQL, [ABSCHLUSS_ANRUF]);
    assert.deepEqual(zeile, { status: "completed", summary: null, result: null });
    await stoerung.beheben();
  } finally {
    await srv.stop();
  }
});
