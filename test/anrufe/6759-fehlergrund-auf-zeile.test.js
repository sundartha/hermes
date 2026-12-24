import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import pg from "pg";

import { starteHermesMitPglite, LOGIN_SUB, START_FRIST_MS } from "../abrechnung/server-mit-testdatenbank.js";
import { fristSignal } from "../gemeinsam/antwortfrist.mjs";
import { OWNER_TEST_NUMBER } from "../helpers.js";

const ZEITGRENZE_MS = 120_000;
const TELNYX = "https://telnyx.kv2.invalid";
const ANRUFER = "+4915112346759";
const EL_ZIELE = ["+4917312346751", "+4917312346752"];
const HTTP_OK = 200;
const HTTP_BAD_GATEWAY = 502;
const KUNDE = "t_6759_kunde";
const ANDERER = "t_6759_anderer";
const GRUND_LOG = "[anrufe] Fehlergrund schreiben fehlgeschlagen call=";
const WIEDERGABE_GRUND = "vorspann_nicht_abgespielt";

process.env.ELEVENLABS_OUTBOUND_ENABLED = "true";
process.env.ELEVENLABS_OUTBOUND_UEBER_TELNYX = "true";
process.env.ELEVENLABS_OUTBOUND_VORSPANN = "true";
process.env.ELEVENLABS_RESULT_POLL_MS = "60000";

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "", vorspannWahlAbgelehnt: true });
const { makePgStore, pgliteAlsRolleOhneSuperuser, warteBis } = await import("../pg-helpers.js");

const SPERRE_SQL = `CREATE OR REPLACE FUNCTION grund_gesperrt() RETURNS trigger AS $$ BEGIN
  IF NEW.failure_reason IS DISTINCT FROM OLD.failure_reason AND NEW.status = OLD.status THEN RAISE EXCEPTION 'grund gesperrt'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER grund_gesperrt BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION grund_gesperrt()`;
const SPERRE_WEG_SQL = "DROP TRIGGER grund_gesperrt ON call";

const PROBE_SQL = `CREATE TABLE grund_probe (anweisung text, sperre text, mandant text);
  CREATE FUNCTION grund_beobachten() RETURNS trigger AS $$ BEGIN
  INSERT INTO grund_probe VALUES (current_setting('statement_timeout'), current_setting('lock_timeout'), current_setting('app.current_tenant'));
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER grund_beobachten BEFORE UPDATE ON call FOR EACH ROW
  WHEN (NEW.failure_reason IS DISTINCT FROM OLD.failure_reason) EXECUTE FUNCTION grund_beobachten()`;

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

const neuerAnruf = (store) =>
  store.createCall({ direction: "outbound", from: "+4930555006759", to: "+4915112346700", goal: "Test", tenantId: KUNDE, provider: "telnyx" });

async function mitAnruf(mitschrift) {
  const db = await pgliteAlsRolleOhneSuperuser();
  await neueInstanz(db);
  for (const mandant of [KUNDE, ANDERER]) {
    await setzeKontext(db, mandant);
    await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [mandant]);
  }
  const a = await neueInstanz(db, mitschrift);
  const call = neuerAnruf(a);
  await a.persistCall(call.id);
  await a.drainFlushes();
  return { db, a, callId: call.id };
}

async function zeileVon(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query("SELECT status, failure_reason FROM call WHERE id = $1", [callId]);
  return rows[0];
}

async function vermerke(store, callId, grund) {
  await store.recordFailureReason(callId, grund);
  await store.drainFlushes();
}

test("6759 K1: Instanz B hat den Anruf uebernommen, A vermerkt den Grund, B speichert: die Zeile behaelt den Grund", async () => {
  const { db, a, callId } = await mitAnruf();
  const b = await neueInstanz(db);
  await b.attachActiveCall(callId);
  await vermerke(a, callId, "max-duration");
  await b.save();
  await b.drainFlushes();
  assert.equal((await zeileVon(db, callId)).failure_reason, "max-duration");
});

test("6759 K1: B mit veralteter Kopie vermerkt einen zweiten Grund: die Zeile behaelt den ersten und B uebernimmt ihn", async () => {
  const { db, a, callId } = await mitAnruf();
  const b = await neueInstanz(db);
  await b.leseCall(callId);
  await vermerke(a, callId, "max-duration");
  await vermerke(b, callId, "busy");
  assert.equal((await zeileVon(db, callId)).failure_reason, "max-duration");
  assert.equal((await b.leseCall(callId)).failureReason, "max-duration");
});

test("6759 K1: eine Instanz ohne Kopie des Anrufs vermerkt den Grund auf der Zeile", async () => {
  const { db, callId } = await mitAnruf();
  const b = await neueInstanz(db);
  await vermerke(b, callId, "busy");
  assert.equal((await zeileVon(db, callId)).failure_reason, "busy");
});

test("6759 K6: lehnt die Datenbank den Grund ab, bekommt der Aufrufer den Fehler und das Ende beendet den Anruf trotzdem", async () => {
  const { db, a, callId } = await mitAnruf();
  await db.exec(SPERRE_SQL);
  await assert.rejects(async () => a.recordFailureReason(callId, "max-duration"), /grund gesperrt/);
  await a.endCallRecord(callId, "failed", { grund: "max-duration" });
  await a.drainFlushes();
  assert.deepEqual(await zeileVon(db, callId), { status: "failed", failure_reason: "max-duration" });
});

test("6759: der Grund wird festgeschrieben, unter dem Mandanten des Anrufs und mit Fristen fuer Anweisung und Zeilensperre", async () => {
  const { db, a, callId } = await mitAnruf();
  await db.exec(PROBE_SQL);
  await setzeKontext(db, ANDERER);
  await a.recordFailureReason(callId, "max-duration");
  await db.query("ROLLBACK");
  const { rows } = await db.query("SELECT anweisung, sperre, mandant FROM grund_probe");
  assert.deepEqual(rows, [{ anweisung: "5s", sperre: "5s", mandant: KUNDE }]);
  assert.equal((await zeileVon(db, callId)).failure_reason, "max-duration");
});

test("6759: zeigt der Anrufschluessel auf einen anderen Mandanten, bleibt die Zeile unveraendert", async () => {
  const { db, callId } = await mitAnruf();
  const b = await neueInstanz(db);
  await db.query("UPDATE anruf_schluessel SET tenant_id = $2 WHERE call_id = $1", [callId, ANDERER]);
  await vermerke(b, callId, "busy");
  assert.equal((await zeileVon(db, callId)).failure_reason, null);
});

test("6759: fehlt die Zeile, passiert nichts", async () => {
  const { db, a } = await mitAnruf();
  await vermerke(a, "call_unbekannt", "busy");
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query("SELECT failure_reason FROM call");
  assert.deepEqual(rows, [{ failure_reason: null }]);
});

test("6759: ohne Grund fasst der Speicher die Datenbank nicht an", async () => {
  const mitschrift = [];
  const { a, callId } = await mitAnruf(mitschrift);
  mitschrift.length = 0;
  await vermerke(a, callId, null);
  assert.deepEqual(mitschrift, []);
});

const serverZeile = async (sql, werte) => (await laufendesHermes().db.query(sql, werte)).rows;

async function serverAnruf(spalte, wert) {
  const { db } = laufendesHermes();
  const { rows: mandanten } = await db.query("SELECT id FROM tenant");
  for (const { id } of mandanten) {
    await setzeKontext(db, id);
    const rows = await serverZeile(`SELECT * FROM call WHERE ${spalte} = $1`, [wert]);
    if (rows.length > 0) return rows[0];
  }
  return null;
}

async function sperreGrund(t) {
  await laufendesHermes().db.exec(SPERRE_SQL);
  t.after(() => laufendesHermes().db.exec(SPERRE_WEG_SQL));
}

function halteGrundSchreiben(t) {
  const { db } = laufendesHermes();
  let oeffnen;
  const tor = new Promise((offen) => {
    oeffnen = offen;
  });
  const gehalten = [];
  const quelle = new EventEmitter();
  t.mock.method(pg.Pool.prototype, "connect", async () => ({
    query: async (text, params) => {
      if (String(text).includes("SET failure_reason")) {
        gehalten.push(params);
        quelle.emit("aenderung", "gehalten");
        await tor;
      }
      if (params !== undefined) return db.query(text, params);
      return (await db.exec(text)).at(-1) ?? { rows: [] };
    },
    release() {},
  }));
  t.after(() => oeffnen());
  return { gehalten, quelle };
}

function fehlerzeilen(t) {
  const zeilen = [];
  const quelle = new EventEmitter();
  t.mock.method(console, "error", (...teile) => {
    zeilen.push(teile.join(" "));
    quelle.emit("aenderung", "fehlerzeile");
  });
  return { zeilen, quelle };
}

async function stelleAnrufZu(ziel) {
  const antwort = await laufendesHermes().aufwaermen("/api/calls", {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-identity": LOGIN_SUB },
    body: JSON.stringify({ to: ziel, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });
  return { status: antwort.status, body: await antwort.json() };
}

async function betreiberBereit() {
  await laufendesHermes().anmelden();
  await laufendesHermes().betreiberDarfAnrufen();
}

test("6759 K6: scheitert der Anbieterstart und lehnt die Datenbank den Grund ab, endet der Anruf abgerechnet und mit freier Reserve", { timeout: ZEITGRENZE_MS }, async (t) => {
  await betreiberBereit();
  await sperreGrund(t);
  const { zeilen } = fehlerzeilen(t);
  const { status, body } = await stelleAnrufZu("+4917312346750");
  assert.equal(status, HTTP_BAD_GATEWAY, JSON.stringify(body));
  const ende = await laufendesHermes().warteBis(t, async () => {
    const zeile = await serverAnruf("to_e164", "+4917312346750");
    return zeile?.billed_at ? zeile : null;
  });
  assert.equal(ende.status, "failed");
  assert.equal(ende.failure_reason, "not-placed:start-403");
  assert.deepEqual(await serverZeile("SELECT call_id FROM budget_reservierung WHERE call_id = $1", [ende.id]), []);
  assert.ok(zeilen.includes(`${GRUND_LOG}${ende.id}: grund gesperrt`), zeilen.join("\n"));
});

async function formular(pfad, felder) {
  const antwort = await laufendesHermes().aufwaermen(pfad, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(felder).toString(),
  });
  return { status: antwort.status, xml: await antwort.text() };
}

async function wartenderEingang(sid) {
  const annahme = await formular("/voice/incoming", { CallSid: sid, From: ANRUFER, To: OWNER_TEST_NUMBER.e164 });
  assert.equal(annahme.status, HTTP_OK);
  assert.match(annahme.xml, /el-rueckfall/);
  const call = await serverAnruf("twilio_sid", sid);
  return { sid, callId: call.id };
}

const rueckfall = ({ sid, callId }) => formular(`/voice/el-rueckfall?callId=${callId}&quelle=dial`, { CallSid: sid });

async function ueblicherFehlersatz() {
  const antwort = await rueckfall(await wartenderEingang("v3:6759-ueblich"));
  assert.equal(antwort.status, HTTP_OK);
  assert.match(antwort.xml, /<Say[\s\S]*<Hangup/);
  return antwort.xml;
}

test("6759 K10: lehnt die Datenbank den Grund ab, antwortet der Fehlersatz mit 200 und demselben XML", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ueblich = await ueblicherFehlersatz();
  const eingang = await wartenderEingang("v3:6759-abgelehnt");
  await sperreGrund(t);
  const { zeilen, quelle } = fehlerzeilen(t);
  assert.deepEqual(await rueckfall(eingang), { status: HTTP_OK, xml: ueblich });
  await warteBis(t, { quellen: [quelle] }, () => zeilen.includes(`${GRUND_LOG}${eingang.callId}: grund gesperrt`));
});

test("6759 K10: ist das Schreiben des Grunds noch offen, antwortet der Fehlersatz trotzdem mit 200 und demselben XML", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ueblich = (await rueckfall(await wartenderEingang("v3:6759-vergleich"))).xml;
  const eingang = await wartenderEingang("v3:6759-offen");
  const sperre = halteGrundSchreiben(t);
  assert.deepEqual(await rueckfall(eingang), { status: HTTP_OK, xml: ueblich });
  await warteBis(t, { quellen: [sperre.quelle] }, () => sperre.gehalten.length > 0);
  assert.equal(sperre.gehalten.length, 1);
});

function telnyxNimmtAn(t) {
  const aufgelegt = [];
  const gewaehlt = [];
  const ereignisse = new EventEmitter();
  const echt = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, optionen = {}) => {
    const ziel = String(url);
    if (new URL(ziel).origin !== TELNYX) return echt(url, { ...optionen, signal: AbortSignal.any([fristSignal({ wartezeitMs: START_FRIST_MS }), ...(optionen.signal ? [optionen.signal] : [])]) });
    const befehl = ziel === `${TELNYX}/v2/calls` ? JSON.parse(optionen.body).command_id : null;
    const bein = befehl?.endsWith("-el") ? `cc_el_${befehl}` : `cc_callee_${befehl}`;
    if (befehl) gewaehlt.push(bein);
    if (ziel.endsWith("/actions/hangup")) {
      aufgelegt.push(decodeURIComponent(ziel.split("/").at(-3)));
      ereignisse.emit("aenderung", "aufgelegt");
    }
    return new Response(JSON.stringify({ data: { call_control_id: bein, result: "ok" } }), { status: HTTP_OK, headers: { "content-type": "application/json" } });
  });
  return { aufgelegt, gewaehlt, ereignisse };
}

async function vorspannEreignis(callId, daten) {
  const antwort = await laufendesHermes().aufwaermen(`/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: { id: `evt-${daten.event_type}-${callId}`, event_type: daten.event_type, payload: daten.payload } }),
  });
  assert.equal(antwort.status, HTTP_OK);
}

async function abgehobenerVorspann(t, anbieter, ziel) {
  const start = await stelleAnrufZu(ziel);
  assert.equal(start.status, HTTP_OK, JSON.stringify(start.body));
  const { callId } = start.body;
  const [callee] = anbieter.gewaehlt;
  await vorspannEreignis(callId, { event_type: "call.answered", payload: { call_control_id: callee } });
  const zeile = await laufendesHermes().warteBis(t, async () => {
    const gelesen = await serverAnruf("id", callId);
    return gelesen?.el_call_control_id ? gelesen : null;
  });
  return { callId, beine: [callee, zeile.el_call_control_id] };
}

const wiedergabeScheitert = ({ callId, beine }) =>
  vorspannEreignis(callId, { event_type: "call.playback.ended", payload: { call_control_id: beine[0], status: "file_not_found" } });

test("6759 K10: lehnt die Datenbank den Grund ab, legt die gescheiterte Wiedergabe trotzdem beide Beine auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  await betreiberBereit();
  const anbieter = telnyxNimmtAn(t);
  const anruf = await abgehobenerVorspann(t, anbieter, EL_ZIELE[0]);
  await sperreGrund(t);
  const { zeilen, quelle } = fehlerzeilen(t);
  await wiedergabeScheitert(anruf);
  await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.aufgelegt.length === anruf.beine.length);
  assert.deepEqual(anbieter.aufgelegt.toSorted(), anruf.beine.toSorted());
  await warteBis(t, { quellen: [quelle] }, () => zeilen.some((zeile) => zeile.includes(`[el-vorspann] vermerk fehlgeschlagen call=${anruf.callId}: grund gesperrt`)));
});

test("6759 K10: ist das Schreiben des Grunds noch offen, legt die gescheiterte Wiedergabe trotzdem beide Beine auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  await betreiberBereit();
  const anbieter = telnyxNimmtAn(t);
  const anruf = await abgehobenerVorspann(t, anbieter, EL_ZIELE[1]);
  const sperre = halteGrundSchreiben(t);
  await wiedergabeScheitert(anruf);
  await warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.aufgelegt.length === anruf.beine.length);
  assert.deepEqual(anbieter.aufgelegt.toSorted(), anruf.beine.toSorted());
  assert.deepEqual(sperre.gehalten.map((werte) => werte.at(-1)), [WIEDERGABE_GRUND]);
});
