import { AsyncLocalStorage } from "node:async_hooks";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from "../pglite-helfer.js";
import { makePgStore, BOOTSTRAP_TENANT_ID } from "../../src/store/pg.js";
import { makeCallFinish, billThunk } from "../../src/anrufe/eingang.ts";
import { config } from "../../src/config.ts";
import { elevenlabsConvai } from "../../src/elevenlabs/registry.ts";
import { jetztMs } from "../../src/utils/zeitquelle.ts";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { ELEVENLABS_ABGLEICH_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { makeMetering, voiceMinutesOf } from "../../src/billing/eingang.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { kundeKommtVomTestSelbst } from "../helpers/mandant-aufloesen.js";

const ANSWERED_AT = "2026-01-01T00:00:00.000Z";
const ENDED_AT = "2026-01-01T00:05:00.000Z";
const DOMESTIC_FROM = "+4915112345678";
const DOMESTIC_TO = "+4915199999999";

async function oeffneStore(db) {
  const runner = {
    withClient: (fn) =>
      fn({ query: (sql, params) => db.query(sql, params), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return store;
}

function throwing(label) {
  return () => {
    throw new Error(`${label} haette im Fruehe-Return-Zweig nicht laufen duerfen`);
  };
}

function verdrahteFinishCall(pgStore) {
  const store = { ...pgStore, withStoreLock: async (fn) => fn() };
  const callFinish = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: true, smsCostCents: 0 }, privacy: {} },
    metering: makeMetering({ store }),
    messaging: throwing("messaging"),
    summarizeCall: throwing("summarizeCall"),
    planSummarySms: throwing("planSummarySms"),
    audit: throwing("audit"),
  });
  return { store, finishCall: callFinish.finishCall };
}

async function seedeBeendetenCall(store) {
  const call = store.createCall({
    direction: "outbound",
    from: DOMESTIC_FROM,
    to: DOMESTIC_TO,
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  call.answeredAt = ANSWERED_AT;
  await store.setCallEndedAt(call.id, "completed", ENDED_AT);
  return call;
}

const EINMAL_GEBUCHT = Object.freeze({ budgetCents: 0, meterBelege: 1 });

const SPRACHMINUTEN_BELEGE_SQL = "SELECT count(*)::int AS anzahl FROM usage_event WHERE call_id = $1 AND kind = $2";

async function buchungsachsen(db, store, callId) {
  const [{ anzahl }] = (await db.query(SPRACHMINUTEN_BELEGE_SQL, [callId, USAGE_EVENT_KIND.VOICE_MINUTE])).rows;
  return {
    budgetCents: (await store.usageOf(BOOTSTRAP_TENANT_ID)).costCents,
    meterBelege: anzahl,
  };
}

const auflegeEreignis = (store, finishCall, callId) => billThunk(finishCall, store, callId);

test("Positiv-Kontrolle: EIN Auflege-Ereignis bucht auf beiden Wegen genau einmal", async () => {
  const db = await neuePglite();
  const store0 = await oeffneStore(db);
  const { store, finishCall } = verdrahteFinishCall(store0);
  const call = await seedeBeendetenCall(store);

  await auflegeEreignis(store, finishCall, call.id)();

  assert.deepEqual(
    await buchungsachsen(db, store, call.id),
    EINMAL_GEBUCHT,
    "genau ein Beleg voice_minute und beim Auflegen keine Cent-Schätzung auf den Kosten des Mandanten",
  );
  assert.ok((await store.leseCall(call.id)).billedAt, "der Bucht-Riegel steht nach der Buchung");
});

test("(a) sequenziell: dasselbe Auflege-Ereignis zweimal nacheinander bucht nicht doppelt", async () => {
  const db = await neuePglite();
  const store0 = await oeffneStore(db);
  const { store, finishCall } = verdrahteFinishCall(store0);
  const call = await seedeBeendetenCall(store);

  await auflegeEreignis(store, finishCall, call.id)();
  await auflegeEreignis(store, finishCall, call.id)();

  assert.deepEqual(await buchungsachsen(db, store, call.id), EINMAL_GEBUCHT);
});

test("(b) nebenlaeufig: zwei gleichzeitige Auflege-Ereignisse buchen nicht doppelt", async () => {
  const db = await neuePglite();
  const store0 = await oeffneStore(db);
  const { store, finishCall } = verdrahteFinishCall(store0);
  const call = await seedeBeendetenCall(store);

  await Promise.all([
    auflegeEreignis(store, finishCall, call.id)(),
    auflegeEreignis(store, finishCall, call.id)(),
  ]);

  assert.deepEqual(await buchungsachsen(db, store, call.id), EINMAL_GEBUCHT);
});

test("(c) ueber Prozessgrenzen: nach einem Neustart bucht dasselbe Auflege-Ereignis nicht erneut", async () => {
  const db = await neuePglite();
  const ersterProzess = verdrahteFinishCall(await oeffneStore(db));
  const call = await seedeBeendetenCall(ersterProzess.store);

  await auflegeEreignis(ersterProzess.store, ersterProzess.finishCall, call.id)();
  await ersterProzess.store.schreibvorgaengeAbwarten();

  const zweiterProzess = verdrahteFinishCall(await oeffneStore(db));
  assert.equal(
    (await zweiterProzess.store.leseCall(call.id))._finished,
    undefined,
    "der In-Prozess-Marker ueberlebt den Neustart nicht - nur billedAt kann hier riegeln",
  );

  await auflegeEreignis(zweiterProzess.store, zweiterProzess.finishCall, call.id)();

  assert.deepEqual(await buchungsachsen(db, zweiterProzess.store, call.id), EINMAL_GEBUCHT);
});

const ABGLEICH_ZEITGRENZE_MS = 120_000;
const MS_JE_SEKUNDE = 1000;
const MS_JE_MINUTE = 60 * MS_JE_SEKUNDE;
const KLINGELN_MS = 30 * MS_JE_SEKUNDE;
const ABGEHOBEN_VOR_40_MINUTEN_MS = 40 * MS_JE_MINUTE;
const ABGEHOBEN_VOR_5_MINUTEN_MS = 5 * MS_JE_MINUTE;
const HOECHSTDAUER_EINE_STUNDE_S = 3600;
const GESPRAECHSDAUER_185_S = 185;
const ANGEFANGENE_MINUTEN_FUER_185_S = 4;
const ANGEFANGENE_MINUTEN_FUER_40_MINUTEN = 40;
const HTTP_OK = 200;
const HTTP_NICHT_DA = 404;
const HTTP_ELEVENLABS_KAPUTT = 500;
const ABGLEICH_MANDANT = "t_abgleich_anrufe";
const EL_KONTO = { apiKey: ELEVENLABS_ABGLEICH_SCHLUESSEL, apiBase: "https://elevenlabs.abgleich.test" };
const GESPRAECH_PFAD = "/v1/convai/conversations/";

const imAbgleichLauf = new AsyncLocalStorage();

function elevenlabsAttrappe() {
  const stand = { antworten: {}, abrufe: [] };
  stand.fetch = async (adresse) => {
    const ziel = new URL(String(adresse));
    if (ziel.origin !== EL_KONTO.apiBase || !ziel.pathname.startsWith(GESPRAECH_PFAD))
      return Response.json({ detail: "unbekannt" }, { status: HTTP_NICHT_DA });
    const kennung = decodeURIComponent(ziel.pathname.slice(GESPRAECH_PFAD.length));
    stand.abrufe.push(kennung);
    const antwort = stand.antworten[kennung] ?? { status: HTTP_NICHT_DA, rumpf: { detail: "nicht gefunden" } };
    return Response.json(antwort.rumpf, { status: antwort.status });
  };
  return stand;
}

const gespraech = (status, metadata) => ({ status: HTTP_OK, rumpf: { conversation_id: "egal", status, metadata } });

function abgleichKonfiguration() {
  Object.assign(config.auth, { sessionSecret: "abgleich-anrufe-sitzung", workosManagementApiKey: "" });
  Object.assign(config.tenancy, { multiTenant: true, selfServiceEnabled: true });
  Object.assign(config.server, { webDistDir: path.join(os.tmpdir(), "abgleich-anrufe-ohne-web"), publicUrl: "https://abgleich.test" });
}

function logImLaufMitschreiben(t) {
  const imLauf = [];
  const mitschreiben = (...teile) => {
    if (imAbgleichLauf.getStore()) imLauf.push(teile.map(String).join(" "));
  };
  const stumm = ["log", "warn", "error"].map((art) => mock.method(console, art, mitschreiben));
  t.after(() => {
    for (const attrappe of stumm) attrappe.mock.restore();
  });
  return imLauf;
}

function abhaengigkeitenFuerApp({ store, runner, elevenlabs, plaene }) {
  const callFinish = makeCallFinish({
    store,
    config,
    metering: makeMetering({ store }),
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall: async () => null,
    audit: () => {},
    metrics: { logCallCapacity: () => {} },
  });
  const leseGespraech = (kennung) => {
    if (!imAbgleichLauf.getStore()) return Promise.reject(new Error("Testaufbau: ElevenLabs nur im ausdruecklichen Lauf"));
    return elevenlabsConvai().fetchConversation({ fetchImpl: elevenlabs.fetch, account: EL_KONTO, conversationId: kennung });
  };
  const nichts = () => {};
  return {
    config,
    store,
    audit: nichts,
    callFinish,
    leseGespraech,
    lifecycle: { armMaxDurationTimer: nichts, armReserveReleaseTimer: nichts, reattachActiveCallByControlId: async () => {} },
    provisioning: {
      triggerTenantProvisioning: async () => ({ ok: false, fehler: "im_test_nicht_gebraucht" }),
      plane: async (name, intervallMs, lauf) => {
        plaene.push({ name, intervallMs, lauf });
      },
    },
    outboundGates: [],
    requestTenant: nichts,
    requireTenant: nichts,
    mandantAufloesen: kundeKommtVomTestSelbst,
    conversationWatchdog: {},
    ttsStore: {},
    directiveSynth: {},
    voiceRender: { render: nichts, turnDirectives: nichts, sayInCallVoice: nichts, followupTurnDirectives: nichts },
    costTruing: {},
    messaging: {},
    consultDelivery: {},
    createPortalRunner: async () => runner,
  };
}

async function hermesMitAbgleich(t) {
  abgleichKonfiguration();
  const meldungen = logImLaufMitschreiben(t);
  const pg = await makePgTestStore();
  await legeMandantAn(pg.store, ABGLEICH_MANDANT);
  await pg.store.init();
  const elevenlabs = elevenlabsAttrappe();
  const plaene = [];
  const { buildApp } = await import("../../src/app.js");
  const { mitTexterzeugung } = await import("../helpers/texterzeugung.js");
  const { neueAbrechnungsverfolgung } = await import("../helpers/abrechnungsverfolgung.js");
  const abrechnungsverfolgung = neueAbrechnungsverfolgung();
  const { zeitplaeneAnmelden } = await buildApp({ ...mitTexterzeugung(abhaengigkeitenFuerApp({ ...pg, elevenlabs, plaene })), abrechnungsverfolgung });
  await zeitplaeneAnmelden();
  const plan = plaene.find((eintrag) => eintrag.name === "abgleich");
  assert.ok(plan, "buildApp meldet den Zeitplan abgleich an");
  const laufen = async () => {
    await imAbgleichLauf.run(true, () => plan.lauf.lauf());
    await abrechnungsverfolgung.warteAufOffeneAbrechnungen();
    await pg.store.schreibvorgaengeAbwarten();
  };
  return { ...pg, elevenlabs, meldungen, laufen };
}

const isoVor = (ms) => new Date(jetztMs() - ms).toISOString();

async function imMandanten(db, sql, werte) {
  return db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [ABGLEICH_MANDANT]);
    return (await transaktion.query(sql, werte)).rows;
  });
}

async function aktiverAnruf(db, { id, abgehobenVorMs, kennung = null }) {
  const abgehobenAm = isoVor(abgehobenVorMs);
  await imMandanten(
    db,
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, started_at, answered_at,
       provider, max_duration_s, elevenlabs_conversation_id)
     VALUES ($1, $2, $3, 'outbound', 'active', $4, $5, $6, $7, 'telnyx', $8, $9)`,
    [id, ABGLEICH_MANDANT, `tok_${id}`, DOMESTIC_FROM, DOMESTIC_TO, isoVor(abgehobenVorMs + KLINGELN_MS), abgehobenAm, HOECHSTDAUER_EINE_STUNDE_S, kennung],
  );
  return abgehobenAm;
}

async function anrufZeile(db, id) {
  const [zeile] = await imMandanten(db, "SELECT status, answered_at, ended_at, billed_at FROM call WHERE id = $1", [id]);
  return zeile;
}

async function gebuchteMinuten(db, id) {
  const zeilen = await imMandanten(db, "SELECT quantity FROM usage_event WHERE call_id = $1 AND kind = $2", [id, USAGE_EVENT_KIND.VOICE_MINUTE]);
  return zeilen.map((zeile) => Number(zeile.quantity));
}

test("Stundenabgleich-Anrufe-1: ein seit 40 Minuten aktiver Anruf, dessen Gespraech bei ElevenLabs mit 185 s beendet ist, endet 185 s nach dem Abheben und bucht 4 angefangene Minuten wie im Alltag", { timeout: ABGLEICH_ZEITGRENZE_MS }, async (t) => {
  const hermes = await hermesMitAbgleich(t);
  const abgehobenAm = await aktiverAnruf(hermes.db, { id: "call_abgleich_fertig", abgehobenVorMs: ABGEHOBEN_VOR_40_MINUTEN_MS, kennung: "conv_abgleich_fertig" });
  hermes.elevenlabs.antworten.conv_abgleich_fertig = gespraech("done", { call_duration_secs: GESPRAECHSDAUER_185_S });

  await hermes.laufen();

  const zeile = await anrufZeile(hermes.db, "call_abgleich_fertig");
  assert.equal(zeile.status, "completed", "der Lauf von abgleich beendet einen Anruf, dessen Gespraech bei ElevenLabs done ist");
  assert.equal(Date.parse(zeile.ended_at) - Date.parse(abgehobenAm), GESPRAECHSDAUER_185_S * MS_JE_SEKUNDE, "das Ende liegt 185 s nach dem Abheben");
  assert.ok(zeile.billed_at, "der beendete Anruf ist abgerechnet");
  const imAlltag = voiceMinutesOf({ answeredAt: abgehobenAm, endedAt: new Date(Date.parse(abgehobenAm) + GESPRAECHSDAUER_185_S * MS_JE_SEKUNDE).toISOString() });
  assert.equal(imAlltag, ANGEFANGENE_MINUTEN_FUER_185_S);
  const gebucht = await gebuchteMinuten(hermes.db, "call_abgleich_fertig");
  assert.deepEqual(gebucht, [imAlltag], "gebucht sind die Minuten eines im Alltag nach 185 s gemeldeten Endes");
  assert.notDeepEqual(gebucht, [ANGEFANGENE_MINUTEN_FUER_40_MINUTEN], "nicht die 40 Minuten seit dem Abheben");
  assert.ok(hermes.meldungen.some((zeile) => zeile.includes("[abgleich] stripe")), `scheitert der Schritt stripe, laeuft der Schritt anrufe trotzdem; Log: ${hermes.meldungen.join(" | ")}`);
});

const UNKLARE_GESPRAECHE = [
  ["laeuft noch", "call_abgleich_laeuft", gespraech("in-progress", { call_duration_secs: GESPRAECHSDAUER_185_S })],
  ["wird noch verarbeitet", "call_abgleich_verarbeitung", gespraech("processing", { call_duration_secs: GESPRAECHSDAUER_185_S })],
  ["done ohne Dauer", "call_abgleich_ohne_dauer", gespraech("done", {})],
  ["done mit Dauer als Text", "call_abgleich_dauer_text", gespraech("done", { call_duration_secs: String(GESPRAECHSDAUER_185_S) })],
  ["done mit negativer Dauer", "call_abgleich_dauer_negativ", gespraech("done", { call_duration_secs: -GESPRAECHSDAUER_185_S })],
  ["Fehler bei ElevenLabs", "call_abgleich_el_kaputt", { status: HTTP_ELEVENLABS_KAPUTT, rumpf: { detail: "kaputt" } }],
  ["Gespraech unbekannt", "call_abgleich_el_unbekannt", { status: HTTP_NICHT_DA, rumpf: { detail: "nicht gefunden" } }],
];

test("Stundenabgleich-Anrufe-2: ist das Gespraech bei ElevenLabs nicht sicher mit Dauer beendet, bleibt der Anruf aktiv, nichts wird gebucht, und das Log nennt [abgleich] anrufe mit dem Anruf", { timeout: ABGLEICH_ZEITGRENZE_MS }, async (t) => {
  const hermes = await hermesMitAbgleich(t);
  for (const [, id, antwort] of UNKLARE_GESPRAECHE) {
    await aktiverAnruf(hermes.db, { id, abgehobenVorMs: ABGEHOBEN_VOR_40_MINUTEN_MS, kennung: `conv_${id}` });
    hermes.elevenlabs.antworten[`conv_${id}`] = antwort;
  }

  await hermes.laufen();

  assert.deepEqual(
    [...hermes.elevenlabs.abrufe].sort(),
    UNKLARE_GESPRAECHE.map(([, id]) => `conv_${id}`).sort(),
    "der Lauf von abgleich fragt ElevenLabs nach jedem alten Anruf mit Gespraechskennung",
  );
  for (const [fall, id] of UNKLARE_GESPRAECHE) {
    const zeile = await anrufZeile(hermes.db, id);
    assert.equal(zeile.status, "active", `${fall}: der Anruf bleibt aktiv`);
    assert.equal(zeile.ended_at, null, `${fall}: kein Ende geschrieben`);
    assert.equal(zeile.billed_at, null, `${fall}: nichts abgerechnet`);
    assert.deepEqual(await gebuchteMinuten(hermes.db, id), [], `${fall}: keine Minuten gebucht`);
    assert.ok(
      hermes.meldungen.some((meldung) => meldung.includes("[abgleich] anrufe") && meldung.includes(id)),
      `${fall}: eine Logzeile nennt [abgleich] anrufe und den Anruf ${id}; Log: ${hermes.meldungen.join(" | ")}`,
    );
  }
});

test("Stundenabgleich-Anrufe-3: einen Anruf juenger als 10 Minuten und einen ohne Gespraechskennung fragt der Lauf nicht bei ElevenLabs", { timeout: ABGLEICH_ZEITGRENZE_MS }, async (t) => {
  const hermes = await hermesMitAbgleich(t);
  await aktiverAnruf(hermes.db, { id: "call_abgleich_jung", abgehobenVorMs: ABGEHOBEN_VOR_5_MINUTEN_MS, kennung: "conv_abgleich_jung" });
  await aktiverAnruf(hermes.db, { id: "call_abgleich_ohne_kennung", abgehobenVorMs: ABGEHOBEN_VOR_40_MINUTEN_MS });
  await aktiverAnruf(hermes.db, { id: "call_abgleich_alt", abgehobenVorMs: ABGEHOBEN_VOR_40_MINUTEN_MS, kennung: "conv_abgleich_alt" });
  for (const kennung of ["conv_abgleich_jung", "conv_abgleich_alt"])
    hermes.elevenlabs.antworten[kennung] = gespraech("done", { call_duration_secs: GESPRAECHSDAUER_185_S });

  await hermes.laufen();

  assert.deepEqual(hermes.elevenlabs.abrufe, ["conv_abgleich_alt"], "gefragt wird nur der alte Anruf mit Gespraechskennung");
  assert.equal((await anrufZeile(hermes.db, "call_abgleich_alt")).status, "completed", "der alte Anruf mit beendetem Gespraech endet");
  assert.equal((await anrufZeile(hermes.db, "call_abgleich_jung")).status, "active", "der junge Anruf bleibt aktiv");
  assert.equal((await anrufZeile(hermes.db, "call_abgleich_ohne_kennung")).status, "active", "der Anruf ohne Kennung bleibt aktiv");
});
