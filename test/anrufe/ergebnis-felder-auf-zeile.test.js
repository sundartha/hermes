import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { DOMESTIC_TEST_NUMBER, seedState, seedLaufenderAnruf } from "../helpers.js";
import { makePgStore, pgliteAlsRolleOhneSuperuser, starteHermesAufPglite } from "../pg-helpers.js";

const MODELL_URTEIL = {
  summary: "Termin am Dienstag vereinbart.",
  actionItems: [],
  objective_achieved: true,
  outcome: "Termin am Dienstag um 14 Uhr.",
  commitments: [],
  counterparty_commitments: [],
  open_points: [],
  next_step: null,
  facts: [],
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
  const db = await pgliteAlsRolleOhneSuperuser();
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

const KEIN_TERMIN = { outcome: "Kein Termin frei.", reached: "person", counterpartyAnswer: { kind: "declined", text: "Kein Termin frei." }, nextSteps: [] };

const SCHREIBER = [
  {
    name: "recordProviderCallResult",
    schreibe: (store, id) => store.recordProviderCallResult(id, { summary: "[laughs] Termin steht.", objectiveAchieved: true }),
    erwartet: { summary: "Termin steht.", objective_achieved: "true" },
    eigenschaften: { summary: "Termin steht.", objectiveAchieved: true },
  },
  {
    name: "recordCallAssessment",
    schreibe: (store, id) => store.recordCallAssessment(id, { objectiveAchieved: false, result: KEIN_TERMIN }),
    erwartet: { objective_achieved: "false", result: KEIN_TERMIN },
    eigenschaften: { objectiveAchieved: false, result: KEIN_TERMIN },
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
  {
    name: "setzeZusammenfassung",
    schreibe: (store, id) => store.setzeZusammenfassung(id, "[leise] Termin steht."),
    erwartet: { summary: "[leise] Termin steht." },
    eigenschaften: { summary: "[leise] Termin steht." },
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

  test(`6759 K6: ${name}: ein abgelehntes Schreiben holt das naechste Schreiben am selben Anruf nicht nach`, async () => {
    const { db, a, callId } = await mitAnruf();
    hatSchreiber(a, name);
    await db.exec(SPERRE_SQL);
    await fehlerVon(() => schreibe(a, callId));
    await db.exec(SPERRE_AUFHEBEN_SQL);
    await a.recordCostProfile(callId, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
    assert.deepEqual(await zeileVon(db, callId), LEER, `das naechste Schreiben nach dem abgelehnten ${name} schreibt den Wert nicht`);
  });

  test(`6759 K1: ${name}: zu einer unbekannten Kennung liefert der Schreiber null, und der eigene Anruf von A bleibt bei A und bewacht`, async () => {
    const { db, a, callId } = await mitAnruf();
    hatSchreiber(a, name);
    const eigener = await a.leseCall(callId);
    assert.equal(await schreibe(a, UNBEKANNTE_KENNUNG), null, `${name} zu einer unbekannten Kennung liefert null`);
    assert.deepEqual(await a.leseCall(callId), eigener, `${name} zu einer unbekannten Kennung laesst den eigenen Anruf von A unveraendert`);
    assert.equal(a.anrufHierBewacht(callId), true, `${name} zu einer unbekannten Kennung loest die Bewachung des eigenen Anrufs nicht`);
    assert.deepEqual(await zeileVon(db, callId), LEER, `${name} zu einer unbekannten Kennung aendert keinen anderen Anruf`);
    assert.equal(await zeilenZahl(db, UNBEKANNTE_KENNUNG), 0, `${name} zu einer unbekannten Kennung legt keine Zeile an`);
  });

  test(`6759 K3: ${name}: fehlt die Zeile eines Anrufs von A, liefert der Schreiber null, und A bewacht ihn schon vor dem naechsten Schreiben nicht mehr`, async () => {
    const { db, a, callId } = await mitAnruf();
    hatSchreiber(a, name);
    await loescheZeile(db, callId);
    assert.equal(await schreibe(a, callId), null, `${name} zu einer geloeschten Zeile liefert null, auch wenn A den Anruf angelegt hat`);
    assert.equal(a.anrufHierBewacht(callId), false, `nach ${name} zu einer geloeschten Zeile bewacht A den Anruf schon vor dem naechsten Schreiben nicht mehr`);
    await a.recordCostProfile(callId, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);
    assert.equal(await zeilenZahl(db, callId), 0, `nach ${name} zu einer geloeschten Zeile legt das naechste Schreiben sie nicht wieder an`);
  });
}

const ABSCHLUSS_ANRUF = "call_6759_abschluss";
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const BEANTWORTET_UM = "2026-12-08T09:55:00.000Z";
const FEHLERTEXT_DER_DATENBANK = "Schreiben abgelehnt 6759";
const ZUSAMMENFASSUNG_GESPERRT_FUNKTION_SQL = `CREATE FUNCTION zusammenfassung_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION '${FEHLERTEXT_DER_DATENBANK}'; END $$ LANGUAGE plpgsql`;
const ZUSAMMENFASSUNG_GESPERRT_TRIGGER_SQL = `CREATE TRIGGER zusammenfassung_gesperrt BEFORE UPDATE ON call FOR EACH ROW
  WHEN (NEW.summary IS DISTINCT FROM OLD.summary) EXECUTE FUNCTION zusammenfassung_gesperrt()`;
const ABSCHLUSS_ZEILE_SQL = "SELECT status, summary, objective_achieved, result FROM call WHERE id = $1";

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

test("6759 K6 / #8555: lehnt die Datenbank beim Abschluss ueber /voice/status das Schreiben der Zusammenfassung ab, steht der Fehler mit Schritt im Protokoll und auch die Bewertung nicht auf der Zeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  const seed = beendeterAnrufMitGespraech();
  const gespraeche = await starteFertigeGespraeche(seed.calls);
  t.after(() => gespraeche.close());
  const srv = await starteHermesAufPglite({
    env: { ...gespraeche.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${modellServer.address().port}` },
    seed,
  });
  try {
    await srv.sql(ZUSAMMENFASSUNG_GESPERRT_FUNKTION_SQL);
    await srv.sql(ZUSAMMENFASSUNG_GESPERRT_TRIGGER_SQL);

    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${ABSCHLUSS_ANRUF}`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "completed" }),
    });
    await srv.abschlussAbwarten();

    assert.equal(antwort.status, HTTP_OK);
    await srv.warteBis(t, () => srv.stdout.includes(FEHLERTEXT_DER_DATENBANK));
    const { rows: zeilen } = await srv.sql(ABSCHLUSS_ZEILE_SQL, [ABSCHLUSS_ANRUF]);
    assert.equal(zeilen[0].status, "completed", "der Anruf ist nach der abgelehnten Zusammenfassung beendet");
    assert.equal(zeilen[0].summary, null, "die abgelehnte Zusammenfassung steht nicht auf der Zeile");
    assert.equal(zeilen[0].objective_achieved, null, "Zusammenfassung und Bewertung werden zusammen gespeichert: ohne Zusammenfassung keine Bewertung");
    assert.equal(zeilen[0].result, null, "Zusammenfassung und Ergebnis werden zusammen gespeichert: ohne Zusammenfassung kein Ergebnis");
    const fehlerzeilen = srv.stdout.split("\n").filter((zeile) => zeile.includes(FEHLERTEXT_DER_DATENBANK));
    assert.ok(fehlerzeilen.length > 0, `der Fehler der Datenbank steht mit seinem Text im Protokoll, Ausgabe:\n${srv.stdout}`);
    assert.ok(
      fehlerzeilen.some((zeile) => /zusammenfassung|ergebnis/i.test(zeile.replace(FEHLERTEXT_DER_DATENBANK, ""))),
      `eine Protokollzeile nennt neben dem Fehlertext den Schritt, der gescheitert ist (Zusammenfassung oder Ergebnis schreiben): ${JSON.stringify(fehlerzeilen)}`,
    );
  } finally {
    await srv.stop();
  }
});
