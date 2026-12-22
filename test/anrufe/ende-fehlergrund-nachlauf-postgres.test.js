import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { fristSignal } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesMitPglite, LOGIN_SUB } from "../abrechnung/server-mit-testdatenbank.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const KONVERSATION = "conv_ende_grund_nachlauf";
const ANRUF_BEGINN = "2099-01-01T00:00:00.000Z";
const FRIST_FAELLIG = "2026-01-01T00:00:00.000Z";
const BESETZT = "busy";

process.env.ELEVENLABS_OUTBOUND_ENABLED = "true";
process.env.FRISTEN_TAKT_MS = "40";

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "" });
const speicher = await import("../../src/store.js");
const { makePgStore, pgliteAlsRolleOhneSuperuser } = await import("../pg-helpers.js");

const GRUND_ALLEIN_ABGELEHNT_SQL = `CREATE FUNCTION grund_allein_abgelehnt() RETURNS trigger AS $$ BEGIN
  IF NEW.status = OLD.status AND NEW.failure_reason IS DISTINCT FROM OLD.failure_reason THEN
    RAISE EXCEPTION 'Schreiben nur des Grunds abgelehnt';
  END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER grund_allein_abgelehnt BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION grund_allein_abgelehnt()`;
const GRUND_ALLEIN_FREI_SQL = "DROP TRIGGER grund_allein_abgelehnt ON call; DROP FUNCTION grund_allein_abgelehnt()";
const ENDE_OHNE_GRUND_ABGELEHNT_SQL = `CREATE FUNCTION ende_ohne_grund_abgelehnt() RETURNS trigger AS $$ BEGIN
  IF OLD.status = 'active' AND NEW.status <> 'active' AND NEW.failure_reason IS NULL THEN
    RAISE EXCEPTION 'Ende ohne Grund abgelehnt';
  END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER ende_ohne_grund_abgelehnt BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION ende_ohne_grund_abgelehnt()`;
const ENDE_OHNE_GRUND_FREI_SQL = "DROP TRIGGER ende_ohne_grund_abgelehnt ON call; DROP FUNCTION ende_ohne_grund_abgelehnt()";

const besetzt = {
  conversation_id: KONVERSATION,
  status: "done",
  transcript: [],
  analysis: null,
  metadata: { call_duration_secs: 0, error: { reason: "SIP Status: 486 Busy Here" } },
};
const angenommen = {
  conversation_id: KONVERSATION,
  status: "done",
  transcript: [{ role: "agent", message: "Guten Tag." }, { role: "user", message: "Hallo." }],
  analysis: null,
  metadata: { call_duration_secs: 30, error: null },
};

const VORBEDINGUNG_SQL = `UPDATE call SET cost_profile = $2, started_at = $3, answered_at = $3, elevenlabs_conversation_id = $4
  WHERE id = $1`;

async function setzeVorbedingung({ callId, tenantId }) {
  const verbindung = await new pg.Pool().connect();
  try {
    await verbindung.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
    await verbindung.query(VORBEDINGUNG_SQL, [callId, KOSTENPROFIL.EL_CONVAI_SIP, ANRUF_BEGINN, KONVERSATION]);
  } finally {
    verbindung.release();
  }
}

async function laufenderAnruf(hermes, ziel) {
  await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  const call = speicher.createCall({ direction: "outbound", from: "+4930555006792", to: ziel, tenantId, provider: "telnyx" });
  await speicher.persistCall(call.id);
  await setzeVorbedingung({ callId: call.id, tenantId });
  speicher.save();
  await speicher.drainFlushes();
  await speicher.setzeAbfrageFrist({ callId: call.id, tenantId, faelligAt: FRIST_FAELLIG });
  return { callId: call.id, tenantId };
}

function anbieterMeldet(t, gespraech) {
  const echt = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, optionen = {}) => {
    if (String(url).includes(`/v1/convai/conversations/${KONVERSATION}`) && optionen.method !== "DELETE")
      return new Response(JSON.stringify(gespraech), { status: HTTP_OK, headers: { "content-type": "application/json" } });
    return echt(url, { ...optionen, signal: fristSignal() });
  });
}

async function zeileVon({ callId, tenantId }) {
  const verbindung = await new pg.Pool().connect();
  try {
    await verbindung.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
    const { rows } = await verbindung.query("SELECT status, failure_reason FROM call WHERE id = $1", [callId]);
    return rows[0];
  } finally {
    verbindung.release();
  }
}

async function beendeUeberNachlauf(t, { gespraech, sperre, frei, ziel }) {
  const hermes = laufendesHermes();
  await hermes.db.exec(sperre);
  t.after(() => hermes.db.exec(frei));
  anbieterMeldet(t, gespraech);
  const anruf = await laufenderAnruf(hermes, ziel);
  const zeile = await hermes.warteBis(t, async () => {
    const gelesen = await zeileVon(anruf);
    return gelesen.status !== "active" && gelesen;
  });
  const antwort = await hermes.anfrage(`/api/calls/${anruf.callId}`, { headers: { "x-internal-identity": LOGIN_SUB } });
  assert.equal(antwort.status, HTTP_OK);
  const { status, failureReason } = await antwort.json();
  return { zeile, angezeigt: { status, failure_reason: failureReason ?? null } };
}

test("Nachlauf-Ende: lehnt die Datenbank das einzelne Schreiben des Grunds ab, zeigt GET /api/calls/:id failed mit busy", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { zeile, angezeigt } = await beendeUeberNachlauf(t, { gespraech: besetzt, sperre: GRUND_ALLEIN_ABGELEHNT_SQL, frei: GRUND_ALLEIN_FREI_SQL, ziel: "+4917312346792" });
  assert.deepEqual(zeile, { status: "failed", failure_reason: BESETZT });
  assert.deepEqual(angezeigt, zeile);
});

test("Nachlauf-Ende: die Zeile verlaesst active nie ohne Grund, schon das Statement des Endes traegt busy", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { zeile } = await beendeUeberNachlauf(t, { gespraech: besetzt, sperre: ENDE_OHNE_GRUND_ABGELEHNT_SQL, frei: ENDE_OHNE_GRUND_FREI_SQL, ziel: "+4917312346793" });
  assert.deepEqual(zeile, { status: "failed", failure_reason: BESETZT });
});

test("Nachlauf-Ende: ein angenommener Anruf endet completed ohne Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { zeile, angezeigt } = await beendeUeberNachlauf(t, { gespraech: angenommen, sperre: GRUND_ALLEIN_ABGELEHNT_SQL, frei: GRUND_ALLEIN_FREI_SQL, ziel: "+4917312346794" });
  assert.deepEqual(zeile, { status: "completed", failure_reason: null });
  assert.deepEqual(angezeigt, zeile);
});

const ENDE_KUNDE = "t_ende_grund_nur_ende";
const ENDE_ZIEL = "+4915112346792";
const ENDE_ZEIT = "2030-01-02T03:04:05.000Z";
const FLUSH_ANWEISUNG = /INSERT INTO call\b[\s\S]*ON CONFLICT \(id\) DO UPDATE SET/;

const protokollierenderRunnerFuer = (db, anweisungen) => ({
  withClient: (fn) =>
    fn({
      query: (text, params) => {
        anweisungen.push(text);
        return db.query(text, params);
      },
      exec: (sql) => db.exec(sql),
    }),
});

const speichernMitUeberschreiben = (anweisungen) => anweisungen.filter((text) => FLUSH_ANWEISUNG.test(text));

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function grundAlleinAbgelehnt(store, db, callId) {
  await db.exec(GRUND_ALLEIN_ABGELEHNT_SQL);
  await assert.rejects(store.recordFailureReason(callId, "busy"));
}

async function neueInstanz(db, anweisungen = []) {
  const store = makePgStore(protokollierenderRunnerFuer(db, anweisungen));
  await store.init();
  return store;
}

async function mitKunden(db, anweisungen) {
  await neueInstanz(db);
  await setzeKontext(db, ENDE_KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [ENDE_KUNDE]);
  return neueInstanz(db, anweisungen);
}

async function legeAn(store) {
  const call = store.createCall({ direction: "outbound", from: "+4930555000300", to: ENDE_ZIEL, goal: "Test", tenantId: ENDE_KUNDE });
  await store.persistCall(call.id);
  return call;
}

async function zeileDirekt(db, callId) {
  await setzeKontext(db, ENDE_KUNDE);
  const { rows } = await db.query(`SELECT status, failure_reason FROM call WHERE id = $1`, [callId]);
  return rows[0];
}

test("Ende-Grund allein: ohne den Flush schreibt endCallRecord Status und Grund in einem Statement", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const anweisungen = [];
  const store = await mitKunden(db, anweisungen);
  const call = await legeAn(store);
  await grundAlleinAbgelehnt(store, db, call.id);
  await store.endCallRecord(call.id, "failed", { grund: BESETZT });
  await store.save();
  await store.drainFlushes();
  assert.deepEqual(
    speichernMitUeberschreiben(anweisungen),
    [],
    "kein Statement des Speicherns ueberschreibt die Anrufzeile mit ON CONFLICT (id) DO UPDATE SET",
  );
  assert.deepEqual(await zeileDirekt(db, call.id), { status: "failed", failure_reason: "busy" });
});

test("Ende-Grund allein: ohne den Flush schreibt beendeAnrufMitGrund Status und Grund in einem Statement", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const anweisungen = [];
  const store = await mitKunden(db, anweisungen);
  const call = await legeAn(store);
  await grundAlleinAbgelehnt(store, db, call.id);
  await store.beendeAnrufMitGrund(call.id, "failed", { endedAt: ENDE_ZEIT, grund: BESETZT });
  await store.save();
  await store.drainFlushes();
  assert.deepEqual(
    speichernMitUeberschreiben(anweisungen),
    [],
    "kein Statement des Speicherns ueberschreibt die Anrufzeile mit ON CONFLICT (id) DO UPDATE SET",
  );
  assert.deepEqual(await zeileDirekt(db, call.id), { status: "failed", failure_reason: "busy" });
});
