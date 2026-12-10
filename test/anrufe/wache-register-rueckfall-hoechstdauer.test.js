import { test, after } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import pg from "pg";
import { BASE_ENV, waitUntil } from "../helpers.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { aufraeumenVormerken, vorlage } from "../pglite-helfer.js";
import { poolAufPglite, serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";

const MANDANT = "t_wache_rueckfall";
const MANDANTEN_NUMMER = "+4915799990071";
const ZIEL = "+4915799990072";
const TELNYX_BASIS = "https://telnyx.wache-rueckfall.invalid";
const KONTO = "AC_wache_rueckfall";
const HOECHSTDAUER_S = 60;
const SEKUNDE_MS = 1000;
const HOECHSTDAUER_MS = HOECHSTDAUER_S * SEKUNDE_MS;
const NACH_ABLAUF_MS = 2 * HOECHSTDAUER_MS;
const VOR_DEM_ABHEBEN_MS = 30 * SEKUNDE_MS;
const NACH_START_UEBER_HOECHSTDAUER_MS = 40 * SEKUNDE_MS;
const FEHLTAKTE_ABWARTEN = 4;
const FRIST_MS = 10_000;
const CAP_FAILURE_REASON = "max-duration-cap";
const ISO_JETZT_SQL = `to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const ISO_VOR_ABLAUF_SQL = `to_char((now() - $5::int * interval '1 second') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const FRISTEN_FEHLER = "faellige Fristen lesen fehlgeschlagen";

function umgebungSetzen() {
  Object.assign(process.env, BASE_ENV, pgSpeicherUmgebung("postgres://wache-rueckfall-attrappe.invalid/hermes"), {
    SESSION_SECRET: "wache-rueckfall-signierwert",
    TELNYX_API_KEY: "KEYtest-wache-rueckfall",
    TELNYX_API_BASE: TELNYX_BASIS,
    TELNYX_ACCOUNT_SID: KONTO,
    FRISTEN_TAKT_MS: "40",
    BUDGET_WATCHDOG_INTERVAL_MS: "0",
  });
}

const stoerung = { fristenLesen: false };

function fristenLesenStoerbar(db) {
  return {
    query: (text, params) => {
      const istFristenLesen = String(text).includes("frist_lease_bis") && String(text).includes("FOR UPDATE SKIP LOCKED");
      if (stoerung.fristenLesen && istFristenLesen) return Promise.reject(new Error("Fristen-Tabelle gestört (Test)"));
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
}

async function datenbankAnlegen(storeHolen) {
  const anlegen = aufraeumenVormerken(storeHolen);
  const db = await anlegen(await vorlage("leer", async () => {}, []));
  await db.exec(`CREATE ROLE wache_rueckfall_app NOSUPERUSER NOBYPASSRLS;
    GRANT CREATE, USAGE ON SCHEMA public TO wache_rueckfall_app;
    SET ROLE wache_rueckfall_app;`);
  poolAufPglite(fristenLesenStoerbar(db));
  return db;
}

const anlegenTor = { kontext: new AsyncLocalStorage(), offen: null };

function verbindungenHinterTor() {
  const echtesVerbinden = pg.Pool.prototype.connect;
  pg.Pool.prototype.connect = async function verbindenHinterTor() {
    if (anlegenTor.kontext.getStore() && anlegenTor.offen) await anlegenTor.offen;
    return echtesVerbinden.call(this);
  };
}

function torSchliessen() {
  let oeffnen;
  anlegenTor.offen = new Promise((erfuellen) => {
    oeffnen = erfuellen;
  });
  return () => {
    anlegenTor.offen = null;
    oeffnen();
  };
}

function aussenweltAbfangen() {
  const auflegen = [];
  globalThis.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    const methode = (optionen.method ?? "GET").toUpperCase();
    if (ziel.origin === TELNYX_BASIS && methode === "POST") {
      auflegen.push(decodeURIComponent(ziel.pathname));
      return new Response("{}", { status: 200 });
    }
    throw new Error(`Testaufbau: Zugriff nach außen gesperrt (${methode} ${ziel.origin}${ziel.pathname})`);
  };
  return auflegen;
}

async function mandantAnlegen(speicher) {
  speicher.load().tenants.push({ id: MANDANT, status: "active", kycLevel: "card", ownerName: "Wache Rückfall" });
  speicher.load().numbers.push({
    id: "num_wache_rueckfall",
    tenantId: MANDANT,
    e164: MANDANTEN_NUMMER,
    provider: "telnyx",
    status: "active",
    providerNumberId: "pnum_wache_rueckfall",
    country: "DE",
    language: "de",
    paymentIntentId: null,
  });
  speicher.save();
  await speicher.drainFlushes();
}

async function fremderAbgelaufenerAnruf(db, { id, carrierId }) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    await tx.query(
      `INSERT INTO call (id, tenant_id, stream_token, twilio_sid, direction, status, started_at, answered_at,
         provider, max_duration_s, frist_hoechstdauer_at)
       VALUES ($1, $2, $3, $4, 'inbound', 'active', ${ISO_VOR_ABLAUF_SQL}, ${ISO_VOR_ABLAUF_SQL}, 'telnyx', $6, now() + interval '1 hour')`,
      [id, MANDANT, `tok_${id}`, carrierId, NACH_ABLAUF_MS / SEKUNDE_MS, HOECHSTDAUER_S],
    );
  });
}

async function zeile(db, id) {
  return db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    const { rows } = await tx.query("SELECT status, failure_reason FROM call WHERE id = $1", [id]);
    return rows[0];
  });
}

async function beendeAufAndererInstanz(db, id) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    await tx.query(`UPDATE call SET status = 'completed', ended_at = ${ISO_JETZT_SQL} WHERE id = $1`, [id]);
  });
}

let store = null;
const fehlerzeilen = [];
umgebungSetzen();
const db = await datenbankAnlegen(() => store);
verbindungenHinterTor();
const auflegen = aussenweltAbfangen();
const echtesError = console.error.bind(console);
console.error = (...teile) => {
  fehlerzeilen.push(teile.map(String).join(" "));
  echtesError(...teile);
};
store = await import("../../src/store.js");
await store.oeffneSpeicher();
await mandantAnlegen(store);
const server = await serverImportieren();
after(() => {
  stoerung.fristenLesen = false;
  server.closeAllConnections();
  server.close();
});

const fristenFehler = () => fehlerzeilen.filter((zeile) => zeile.includes(FRISTEN_FEHLER)).length;

async function zweiFehltakteAbwarten() {
  const vorher = fristenFehler();
  stoerung.fristenLesen = true;
  await waitUntil(() => fristenFehler() >= vorher + FEHLTAKTE_ABWARTEN, { timeoutMs: FRIST_MS });
}

const aufgelegt = (kennung) => auflegen.some((pfad) => pfad.includes(kennung));

function eigenerAnruf({ twilioSid } = {}) {
  return store.createCall({
    direction: "outbound",
    from: MANDANTEN_NUMMER,
    to: ZIEL,
    goal: "Test",
    tenantId: MANDANT,
    provider: "telnyx",
    maxDurationS: HOECHSTDAUER_S,
    ...(twilioSid ? { twilioSid } : {}),
  });
}

test("Wache-Register (1): ein nur gelesener fremder Anruf ist nicht bewacht, und der Rückfall beendet ihn nach zwei fehlgeschlagenen Takten nicht", async () => {
  const id = "call_wache_fremd";
  const carrierId = "CA_wache_fremd";
  await fremderAbgelaufenerAnruf(db, { id, carrierId });
  assert.equal((await store.leseCall(id))?.id, id);
  assert.equal(store.anrufHierBewacht(id), false);
  await zweiFehltakteAbwarten();
  stoerung.fristenLesen = false;
  assert.equal(aufgelegt(carrierId), false, "der Rückfall der Höchstdauer legt einen nur gelesenen fremden Anruf nicht auf");
  assert.deepEqual(await zeile(db, id), { status: "active", failure_reason: null }, "der nur gelesene fremde Anruf bleibt auf der Zeile laufend und ohne Fehlergrund");
});

test("Wache-Register (3): A legt an, B beendet, A liest über attachActiveCall im Mandanten: nicht mehr bewacht, im Rückfall kein Auflegen und kein Fehlergrund", async () => {
  steuereTestUhr({ art: "anhalten" });
  const carrierId = "CA_wache_anderswo_beendet";
  const call = eigenerAnruf({ twilioSid: carrierId });
  await store.persistCall(call.id);
  await store.markAnswered(call.id);
  assert.equal(store.anrufHierBewacht(call.id), true);
  await beendeAufAndererInstanz(db, call.id);
  assert.equal(await store.attachActiveCall(call.id, { mandant: MANDANT }), null);
  assert.equal(store.anrufHierBewacht(call.id), false);
  steuereTestUhr({ art: "vorstellen", ms: NACH_ABLAUF_MS });
  await zweiFehltakteAbwarten();
  stoerung.fristenLesen = false;
  assert.equal(aufgelegt(carrierId), false, "der Rückfall legt einen Anruf nicht auf, den eine andere Instanz beendet hat");
  assert.deepEqual(await zeile(db, call.id), { status: "completed", failure_reason: null }, "der Rückfall schreibt keinen Fehlergrund auf einen anderswo beendeten Anruf");
});

test("Wache-Register (4): solange das Anlegen angehalten ist, finden Datenbank-Leser den eigenen Anruf nicht; nach der Bestätigung bleibt er bewacht und der Rückfall beendet ihn nach Ablauf mit max-duration-cap", async () => {
  steuereTestUhr({ art: "anhalten" });
  const carrierId = "CA_wache_angehalten";
  const oeffnen = torSchliessen();
  const call = anlegenTor.kontext.run(true, () => eigenerAnruf({ twilioSid: carrierId }));
  const anlegen = { bestaetigt: false };
  const bestaetigt = store.persistCall(call.id).then(() => {
    anlegen.bestaetigt = true;
  });
  assert.equal(store.anrufHierBewacht(call.id), true);
  assert.equal(await store.leseCallAusDatenbank(call.id), null);
  assert.equal((await store.activeCallsForSql(MANDANT)).some((anruf) => anruf.id === call.id), false);
  assert.equal(anlegen.bestaetigt, false);
  assert.equal(store.anrufHierBewacht(call.id), true, "ein Lesen ohne Zeile trägt einen eigenen Anruf mit unbestätigtem Anlegen nicht aus");
  oeffnen();
  await bestaetigt;
  assert.equal(store.anrufHierBewacht(call.id), true);
  steuereTestUhr({ art: "vorstellen", ms: NACH_ABLAUF_MS });
  await zweiFehltakteAbwarten();
  await waitUntil(() => aufgelegt(carrierId), { timeoutMs: FRIST_MS });
  stoerung.fristenLesen = false;
  await store.drainFlushes();
  assert.deepEqual(await zeile(db, call.id), { status: "completed", failure_reason: CAP_FAILURE_REASON });
});

test("Wache-Register (2): ein eigener Anruf, der nach dem Eintragen abgehoben wird, endet im Rückfall erst bei answeredAt plus Höchstdauer, über die nachgeführte Auflege-Kennung", async () => {
  steuereTestUhr({ art: "anhalten" });
  const callControlId = "v3:cc_wache_nachgefuehrt";
  const call = eigenerAnruf();
  await store.persistCall(call.id);
  await store.recordCallControlId(call.id, callControlId);
  steuereTestUhr({ art: "vorstellen", ms: VOR_DEM_ABHEBEN_MS });
  await store.markAnswered(call.id);
  steuereTestUhr({ art: "vorstellen", ms: NACH_START_UEBER_HOECHSTDAUER_MS });
  await zweiFehltakteAbwarten();
  assert.equal(aufgelegt(callControlId), false, "vor answeredAt plus Höchstdauer beendet der Rückfall den Anruf nicht, auch wenn der Start länger zurückliegt");
  assert.equal((await zeile(db, call.id)).status, "active");
  steuereTestUhr({ art: "vorstellen", ms: VOR_DEM_ABHEBEN_MS });
  await waitUntil(() => aufgelegt(callControlId), { timeoutMs: FRIST_MS });
  stoerung.fristenLesen = false;
  await store.drainFlushes();
  assert.deepEqual(await zeile(db, call.id), { status: "completed", failure_reason: CAP_FAILURE_REASON });
});
