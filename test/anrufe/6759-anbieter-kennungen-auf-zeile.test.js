import assert from "node:assert/strict";
import { test } from "node:test";

import { fristSignal } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesMitPglite, LOGIN_SUB, START_FRIST_MS } from "../abrechnung/server-mit-testdatenbank.js";
import { waitUntil } from "../helpers.js";

const TELNYX = "https://telnyx.kv2.invalid";
const KUNDE = "t_6759_h4_kunde";
const ANDERER = "t_6759_h4_anderer";
const HTTP_OK = 200;
const HTTP_SERVER_ERROR = 500;
const EL_ZIEL = "+4917312346759";
const SPERRE_NAME = "kennung_gesperrt";

process.env.ELEVENLABS_OUTBOUND_ENABLED = "true";
process.env.ELEVENLABS_OUTBOUND_UEBER_TELNYX = "true";
process.env.ELEVENLABS_OUTBOUND_VORSPANN = "true";
process.env.ELEVENLABS_RESULT_POLL_MS = "60000";

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "", vorspannWahlAbgelehnt: true });
const { makePgStore, pgliteAlsRolleOhneSuperuser } = await import("../pg-helpers.js");

const KENNUNGEN = [
  { name: "Gespraechs-ID", spalte: "elevenlabs_conversation_id", eigenschaft: "elevenlabsConversationId", schreibe: (s, id, wert) => s.recordElevenlabsConversationId(id, wert), von: "conv_a", nach: "conv_b" },
  { name: "SIP-Kennung", spalte: "sip_call_id", eigenschaft: "sipCallId", schreibe: (s, id, wert) => s.recordSipCallId(id, wert), von: "otb_a1234567", nach: "otb_b1234567" },
  { name: "Kostenprofil", spalte: "cost_profile", eigenschaft: "costProfile", schreibe: (s, id, wert) => s.recordCostProfile(id, wert), von: "telnyx_budget", nach: "telnyx_inbound_budget" },
  { name: "Absender", spalte: "from_actual_e164", eigenschaft: "fromActualE164", schreibe: (s, id, wert) => s.recordActualSender(id, { e164: wert, source: "provider_measured" }), von: "+4930111111", nach: "+4930222222" },
  { name: "Kennung des Anbieters", spalte: "call_control_id", eigenschaft: "callControlId", schreibe: (s, id, wert) => s.recordCallControlId(id, wert), von: "cc_a", nach: "cc_b" },
  { name: "Kennung des EL-Beins", spalte: "el_call_control_id", eigenschaft: "elCallControlId", schreibe: (s, id, wert) => s.recordElCallControlId(id, wert), von: "cc_el_a", nach: "cc_el_b" },
];

const runnerFuer = (db, mitschrift = []) => ({
  withClient: (fn) =>
    fn({
      query: (text, params) => {
        mitschrift.push(text);
        return db.query(text, params);
      },
      exec: (sql) => db.exec(sql),
    }),
});
const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db, mitschrift) {
  const store = makePgStore(runnerFuer(db, mitschrift));
  await store.init();
  return store;
}

async function mitAnruf() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await neueInstanz(db);
  for (const mandant of [KUNDE, ANDERER]) {
    await setzeKontext(db, mandant);
    await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [mandant]);
  }
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555006759", to: "+4915112346700", goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  await a.drainFlushes();
  return { db, a, callId: call.id };
}

async function spalteVon(db, callId, spalte) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query(`SELECT ${spalte} AS wert FROM call WHERE id = $1`, [callId]);
  return rows[0].wert;
}

for (const { name, spalte, eigenschaft, schreibe, von, nach } of KENNUNGEN) {
  test(`6759 K1: ${name}: B hat eine Kopie, A schreibt, B speichert die Kopie: die Zeile behaelt den Wert von A`, async () => {
    const { db, a, callId } = await mitAnruf();
    const b = await neueInstanz(db);
    await b.attachActiveCall(callId);
    await schreibe(a, callId, von);
    await a.drainFlushes();
    await b.save();
    await b.drainFlushes();
    assert.equal(await spalteVon(db, callId, spalte), von);
  });

  test(`6759 K1: ${name}: B mit veralteter Kopie schreibt einen zweiten Wert: die Zeile behaelt den ersten und B uebernimmt ihn`, async () => {
    const { db, a, callId } = await mitAnruf();
    const b = await neueInstanz(db);
    await b.leseCall(callId);
    await schreibe(a, callId, von);
    await schreibe(b, callId, nach);
    await b.drainFlushes();
    assert.equal(await spalteVon(db, callId, spalte), von);
    assert.equal(b.getCall(callId)[eigenschaft], von);
  });

  test(`6759 K1: ${name}: eine Instanz ohne Kopie schreibt den Wert auf die Zeile`, async () => {
    const { db, callId } = await mitAnruf();
    const b = await neueInstanz(db);
    await schreibe(b, callId, nach);
    assert.equal(await spalteVon(db, callId, spalte), nach);
  });

  test(`6759 K6: ${name}: lehnt die Datenbank das Schreiben ab, bekommt der Aufrufer den Fehler und die Zeile bleibt`, async () => {
    const { db, a, callId } = await mitAnruf();
    await db.exec(`CREATE FUNCTION ${SPERRE_NAME}() RETURNS trigger AS $$ BEGIN
      IF to_jsonb(NEW) ->> '${spalte}' IS DISTINCT FROM to_jsonb(OLD) ->> '${spalte}' THEN RAISE EXCEPTION 'kennung gesperrt'; END IF;
      RETURN NEW; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER ${SPERRE_NAME} BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION ${SPERRE_NAME}()`);
    await assert.rejects(async () => schreibe(a, callId, von), /kennung gesperrt/);
    await a.endCallRecord(callId, "failed");
    await a.drainFlushes();
    assert.equal(await spalteVon(db, callId, spalte), null);
  });
}

test("6759 K1: der Absender steht mit Nummer und Herkunft auf der Zeile, und B uebernimmt beides von A", async () => {
  const { db, a, callId } = await mitAnruf();
  const b = await neueInstanz(db);
  await b.leseCall(callId);
  await a.recordActualSender(callId, { e164: "+4930111111", source: "tenant_did" });
  await b.recordActualSender(callId, { e164: "+4930222222", source: "provider_measured" });
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query("SELECT from_actual_e164, from_source FROM call WHERE id = $1", [callId]);
  assert.deepEqual(rows, [{ from_actual_e164: "+4930111111", from_source: "tenant_did" }]);
  assert.deepEqual([b.getCall(callId).fromActualE164, b.getCall(callId).fromSource], ["+4930111111", "tenant_did"]);
});

test("6759 K1: fehlt die Zeile, schreibt die Kennung nichts und wirft nicht", async () => {
  const { db, a } = await mitAnruf();
  await a.recordCallControlId("call_unbekannt", "cc_x");
  await setzeKontext(db, KUNDE);
  assert.deepEqual((await db.query("SELECT call_control_id FROM call")).rows, [{ call_control_id: null }]);
});

test("6759 A5: zeigt der Anrufschluessel auf einen anderen Mandanten, bleibt die Zeile unveraendert", async () => {
  const { db, a, callId } = await mitAnruf();
  const b = await neueInstanz(db);
  await db.query("UPDATE anruf_schluessel SET tenant_id = $2 WHERE call_id = $1", [callId, ANDERER]);
  await b.recordCallControlId(callId, "cc_fremd");
  assert.equal(await spalteVon(db, callId, "call_control_id"), null);
  assert.equal(a.getCall(callId).callControlId, null);
});

test("6759: ohne Kennung fasst der Speicher die Datenbank nicht an", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { db, callId } = await mitAnruf();
  const mitschrift = [];
  const b = await neueInstanz(db, mitschrift);
  await b.leseCall(callId);
  mitschrift.length = 0;
  await b.recordSipCallId(callId, undefined);
  await b.recordCostProfile(callId, null);
  await b.recordElevenlabsConversationId(callId, "");
  assert.deepEqual(mitschrift, []);
});

test("6759: eine SIP-Kennung, die keine des Anbieters ist, wird einmal gemeldet und nicht geschrieben", async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  const { db, callId } = await mitAnruf();
  const mitschrift = [];
  const b = await neueInstanz(db, mitschrift);
  await b.leseCall(callId);
  mitschrift.length = 0;
  await b.recordSipCallId(callId, "uuid-keine-otb-kennung");
  assert.deepEqual(mitschrift, []);
  assert.equal(meldungen.filter((meldung) => meldung.includes("[join-schluessel] verworfen")).length, 1);
  assert.equal(await spalteVon(db, callId, "sip_call_id"), null);
});

test("6759 K1: eine SIP-Kennung ohne Anbieter-Kennung wird verworfen: die Zeile bleibt leer, auch neben einer zweiten Instanz", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, callId } = await mitAnruf();
  const mitschrift = [];
  const b = await neueInstanz(db, mitschrift);
  const c = await neueInstanz(db);
  await b.leseCall(callId);
  mitschrift.length = 0;
  await b.recordSipCallId(callId, "SCL_keine_otb_kennung");
  await b.drainFlushes();
  assert.deepEqual(mitschrift.filter((text) => text.startsWith("UPDATE call")), []);
  assert.equal(await spalteVon(db, callId, "sip_call_id"), null);
  assert.equal(b.getCall(callId).sipCallId, null);
  await c.recordSipCallId(callId, "otb_6759gueltig0000000000000");
  assert.equal(await spalteVon(db, callId, "sip_call_id"), "otb_6759gueltig0000000000000");
  await b.recordSipCallId(callId, "SCL_keine_otb_kennung");
  assert.equal(await spalteVon(db, callId, "sip_call_id"), "otb_6759gueltig0000000000000");
});

function telnyxNimmtAn(t) {
  const aufgelegt = [];
  const gewaehlt = [];
  const echt = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, optionen = {}) => {
    const ziel = String(url);
    if (new URL(ziel).origin !== TELNYX) return echt(url, { ...optionen, signal: AbortSignal.any([fristSignal({ wartezeitMs: START_FRIST_MS }), ...(optionen.signal ? [optionen.signal] : [])]) });
    const befehl = ziel === `${TELNYX}/v2/calls` ? JSON.parse(optionen.body).command_id : null;
    const bein = befehl?.endsWith("-el") ? `cc_el_${befehl}` : `cc_callee_${befehl}`;
    if (befehl) gewaehlt.push(bein);
    if (ziel.endsWith("/actions/hangup")) aufgelegt.push(decodeURIComponent(ziel.split("/").at(-3)));
    return new Response(JSON.stringify({ data: { call_control_id: bein, result: "ok" } }), { status: HTTP_OK, headers: { "content-type": "application/json" } });
  });
  return { aufgelegt, gewaehlt };
}

async function sperreSpalte(t, spalte) {
  const { db } = laufendesHermes();
  await db.exec(`CREATE FUNCTION ${SPERRE_NAME}() RETURNS trigger AS $$ BEGIN
    IF to_jsonb(NEW) ->> '${spalte}' IS DISTINCT FROM to_jsonb(OLD) ->> '${spalte}' THEN RAISE EXCEPTION 'kennung gesperrt'; END IF;
    RETURN NEW; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER ${SPERRE_NAME} BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION ${SPERRE_NAME}()`);
  t.after(() => db.exec(`DROP TRIGGER ${SPERRE_NAME} ON call; DROP FUNCTION ${SPERRE_NAME}()`));
}

const stelleAnrufZu = async () => {
  const antwort = await laufendesHermes().aufwaermen("/api/calls", {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-identity": LOGIN_SUB },
    body: JSON.stringify({ to: EL_ZIEL, objective: "Termin vereinbaren" }),
  });
  return { status: antwort.status, body: await antwort.json() };
};

test("6759 K11: lehnt die Datenbank die Kennung des gewaehlten Beins ab, wird das Bein aufgelegt und die Antwort meldet den Fehler", async (t) => {
  await laufendesHermes().anmelden();
  await laufendesHermes().betreiberDarfAnrufen();
  const anbieter = telnyxNimmtAn(t);
  await sperreSpalte(t, "call_control_id");
  const { status } = await stelleAnrufZu();
  assert.equal(status, HTTP_SERVER_ERROR);
  assert.equal(anbieter.gewaehlt.length, 1);
  assert.deepEqual(anbieter.aufgelegt, anbieter.gewaehlt);
});

test("6759 K11: lehnt die Datenbank die Kennung des EL-Beins ab, legt Hermes beide Beine auf", async (t) => {
  await laufendesHermes().anmelden();
  await laufendesHermes().betreiberDarfAnrufen();
  const anbieter = telnyxNimmtAn(t);
  const start = await stelleAnrufZu();
  assert.equal(start.status, HTTP_OK, JSON.stringify(start.body));
  await sperreSpalte(t, "el_call_control_id");
  const [callee] = anbieter.gewaehlt;
  const antwort = await laufendesHermes().aufwaermen(`/voice/vorspann?callId=${start.body.callId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: { id: `evt-answered-${start.body.callId}`, event_type: "call.answered", payload: { call_control_id: callee } } }),
  });
  assert.equal(antwort.status, HTTP_OK);
  const aufgelegte = () => [...new Set(anbieter.aufgelegt)].toSorted();
  await waitUntil(() => anbieter.gewaehlt.length === 2 && aufgelegte().length === 2);
  assert.deepEqual(aufgelegte(), anbieter.gewaehlt.toSorted());
});
