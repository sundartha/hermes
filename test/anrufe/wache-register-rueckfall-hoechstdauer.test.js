import { test, after } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import http from "node:http";
import { text } from "node:stream/consumers";
import pg from "pg";
import { BASE_ENV } from "../helpers.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { mitAntwortfrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { sitzungsSperre } from "../gemeinsam/sitzungs-sperre.js";
import { aufraeumenVormerken, vorlage } from "../testdatenbank.js";
import { poolAufTestdatenbank, serverImportieren, sqlWieHermes, zwischenAusleihen } from "../abrechnung/server-mit-testdatenbank.js";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";

const MANDANT = "t_wache_rueckfall";
const ZWEITER_MANDANT = "t_wache_loeschen";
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
const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const CAP_FAILURE_REASON = "max-duration-cap";
const ISO_JETZT_SQL = `to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const ISO_VOR_ABLAUF_SQL = `to_char((now() - $5::int * interval '1 second') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const FAELLIG_IN_JEDEM_TAKT = "call_wache_ohne_anruf";
const FRISTEN_FEHLER = "faellige Fristen lesen fehlgeschlagen";

function umgebungSetzen() {
  Object.assign(process.env, BASE_ENV, pgSpeicherUmgebung("postgres://wache-rueckfall-attrappe.invalid/hermes"), {
    SESSION_SECRET: "wache-rueckfall-signierwert",
    TELNYX_API_KEY: "KEYtest-wache-rueckfall",
    TELNYX_API_BASE: TELNYX_BASIS,
    TELNYX_ACCOUNT_SID: KONTO,
    FRISTEN_TAKT_MS: "40",
  });
}

const aussenwelt = new EventEmitter();

async function datenbankAnlegen(storeHolen) {
  const anlegen = aufraeumenVormerken(storeHolen);
  const db = await anlegen(await vorlage("leer", async () => {}, []));
  await db.exec(`CREATE ROLE wache_rueckfall_app NOSUPERUSER NOBYPASSRLS CREATEROLE;
    GRANT CREATE, USAGE ON SCHEMA public TO wache_rueckfall_app;
    SET ROLE wache_rueckfall_app;`);
  const ausleihen = sitzungsSperre();
  poolAufTestdatenbank(db, { ausleihen });
  return zwischenAusleihen(db, ausleihen);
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
      aussenwelt.emit("aenderung");
      return new Response("{}", { status: 200 });
    }
    throw new Error(`Testaufbau: Zugriff nach außen gesperrt (${methode} ${ziel.origin}${ziel.pathname})`);
  };
  return auflegen;
}

async function mandantenAnlegen() {
  const { legeMandantAn, legeNummernAn } = await import("../pg-helpers.js");
  await legeMandantAn(db, MANDANT, { kycLevel: "card", ownerName: "Wache Rückfall", ...kontingentSaat() });
  await legeMandantAn(db, ZWEITER_MANDANT, { kycLevel: "card", ownerName: "Wache Löschen" });
  await db.query("SELECT set_config('app.current_tenant', '', false)");
  await db.transaction((tx) =>
    legeNummernAn(tx, {
      numbers: [{
        id: "num_wache_rueckfall",
        tenantId: MANDANT,
        e164: MANDANTEN_NUMMER,
        provider: "telnyx",
        status: "active",
        providerNumberId: "pnum_wache_rueckfall",
        country: "DE",
      }],
    }),
  );
}

async function fremderAbgelaufenerAnruf(db, { id, carrierId }) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    await tx.query(
      `INSERT INTO call (id, tenant_id, stream_token, twilio_sid, direction, status, started_at, answered_at,
         provider, max_duration_s)
       VALUES ($1, $2, $3, $4, 'inbound', 'active', ${ISO_VOR_ABLAUF_SQL}, ${ISO_VOR_ABLAUF_SQL}, 'telnyx', $6)`,
      [id, MANDANT, `tok_${id}`, carrierId, NACH_ABLAUF_MS / SEKUNDE_MS, HOECHSTDAUER_S],
    );
    await setzeFrist((text, werte) => tx.query(text, werte), { callId: id, art: "hoechstdauer", inZeit: "1 hour" });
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
  aussenwelt.emit("aenderung");
  echtesError(...teile);
};
store = await import("../../src/store/eingang.js");
const { warteBis } = await import("../pg-helpers.js");
await store.oeffneSpeicher();
await mandantenAnlegen();
const server = await serverImportieren();
after(() => {
  server.closeAllConnections();
  server.close();
});

const fristenFehler = () => fehlerzeilen.filter((zeile) => zeile.includes(FRISTEN_FEHLER)).length;

const warteAuf = (t, bedingung) => warteBis(t, { quellen: [aussenwelt] }, bedingung);

async function fristenHolenScheitert(t) {
  const vorher = fristenFehler();
  const stoerung = await stoereDatenbank(t, sqlWieHermes, { tabelle: "anruf_frist", bei: "UPDATE", wenn: "OLD.art = 'hoechstdauer'" });
  await sqlWieHermes(`SELECT set_config('app.current_tenant', '${MANDANT}', true);
    INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um)
    VALUES ('${FAELLIG_IN_JEDEM_TAKT}', 'hoechstdauer', '${MANDANT}', '2000-01-01T00:00:00Z')`);
  await warteAuf(t, () => fristenFehler() >= vorher + FEHLTAKTE_ABWARTEN);
  return async function fristenWiederHolbar() {
    await sqlWieHermes(`SELECT set_config('app.current_tenant', '${MANDANT}', true);
      DELETE FROM anruf_frist WHERE call_id = '${FAELLIG_IN_JEDEM_TAKT}'`);
    await stoerung.beheben();
  };
}

async function frageHermes({ methode, pfad, koerper }) {
  const { port } = server.address();
  const { promise, resolve, reject } = Promise.withResolvers();
  const optionen = { host: "127.0.0.1", port, method: methode, path: pfad, headers: { "content-type": "application/json" } };
  const anfrage = mitAntwortfrist(
    http.request(optionen, (antwort) => {
      text(antwort).then((inhalt) => resolve({ status: antwort.statusCode, koerper: JSON.parse(inhalt) })).catch(reject);
    }),
  );
  anfrage.on("error", reject);
  anfrage.end(koerper && JSON.stringify(koerper));
  return promise;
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

test("Wache-Register (1): ein nur gelesener fremder Anruf ist nicht bewacht, und der Rückfall beendet ihn nach zwei fehlgeschlagenen Takten nicht", GRENZE, async (t) => {
  const id = "call_wache_fremd";
  const carrierId = "CA_wache_fremd";
  await fremderAbgelaufenerAnruf(db, { id, carrierId });
  assert.equal((await store.leseCall(id))?.id, id);
  assert.equal(store.anrufHierBewacht(id), false);
  const fristenWiederHolbar = await fristenHolenScheitert(t);
  await fristenWiederHolbar();
  assert.equal(aufgelegt(carrierId), false, "der Rückfall der Höchstdauer legt einen nur gelesenen fremden Anruf nicht auf");
  assert.deepEqual(await zeile(db, id), { status: "active", failure_reason: null }, "der nur gelesene fremde Anruf bleibt auf der Zeile laufend und ohne Fehlergrund");
});

test("Wache-Register (3): A legt an, B beendet, A liest über attachActiveCall im Mandanten: nicht mehr bewacht, im Rückfall kein Auflegen und kein Fehlergrund", GRENZE, async (t) => {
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
  const fristenWiederHolbar = await fristenHolenScheitert(t);
  await fristenWiederHolbar();
  assert.equal(aufgelegt(carrierId), false, "der Rückfall legt einen Anruf nicht auf, den eine andere Instanz beendet hat");
  assert.deepEqual(await zeile(db, call.id), { status: "completed", failure_reason: null }, "der Rückfall schreibt keinen Fehlergrund auf einen anderswo beendeten Anruf");
});

test("Wache-Register (4): solange das Anlegen angehalten ist, finden Datenbank-Leser den eigenen Anruf nicht; nach der Bestätigung bleibt er bewacht und der Rückfall beendet ihn nach Ablauf mit max-duration-cap", GRENZE, async (t) => {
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
  const fristenWiederHolbar = await fristenHolenScheitert(t);
  await warteAuf(t, () => aufgelegt(carrierId));
  await fristenWiederHolbar();
  await store.schreibvorgaengeAbwarten();
  assert.deepEqual(await zeile(db, call.id), { status: "completed", failure_reason: CAP_FAILURE_REASON });
});

test("Wache-Register (2): ein eigener Anruf, der nach dem Eintragen abgehoben wird, endet im Rückfall erst bei answeredAt plus Höchstdauer, über die nachgeführte Auflege-Kennung", GRENZE, async (t) => {
  steuereTestUhr({ art: "anhalten" });
  const callControlId = "v3:cc_wache_nachgefuehrt";
  const call = eigenerAnruf();
  await store.persistCall(call.id);
  await store.recordCallControlId(call.id, callControlId);
  steuereTestUhr({ art: "vorstellen", ms: VOR_DEM_ABHEBEN_MS });
  await store.markAnswered(call.id);
  steuereTestUhr({ art: "vorstellen", ms: NACH_START_UEBER_HOECHSTDAUER_MS });
  const fristenWiederHolbar = await fristenHolenScheitert(t);
  assert.equal(aufgelegt(callControlId), false, "vor answeredAt plus Höchstdauer beendet der Rückfall den Anruf nicht, auch wenn der Start länger zurückliegt");
  assert.equal((await zeile(db, call.id)).status, "active");
  steuereTestUhr({ art: "vorstellen", ms: VOR_DEM_ABHEBEN_MS });
  await warteAuf(t, () => aufgelegt(callControlId));
  await fristenWiederHolbar();
  await store.schreibvorgaengeAbwarten();
  assert.deepEqual(await zeile(db, call.id), { status: "completed", failure_reason: CAP_FAILURE_REASON });
});

const KUNDENWEGE = [
  { methode: "GET", ende: "" },
  { methode: "GET", ende: "/consult" },
  { methode: "POST", ende: "/consult/answer", koerper: { event_id: "c0", answers: ["Ja"] } },
  { methode: "POST", ende: "/cancel" },
];

for (const { methode, ende, koerper } of KUNDENWEGE) {
  test(`Fragt ein anderer Kunde mit ${methode} /api/calls/:id${ende} nach einem laufenden Anruf, bekommt er 404, und Hermes beendet den Anruf trotzdem zur Höchstdauer`, GRENZE, async (t) => {
    steuereTestUhr({ art: "anhalten" });
    const carrierId = `CA_wache_ausgefragt_${methode}${ende.replaceAll("/", "_")}`;
    const call = eigenerAnruf({ twilioSid: carrierId });
    await store.persistCall(call.id);
    await store.markAnswered(call.id);

    const antwort = await frageHermes({ methode, pfad: `/api/calls/${call.id}${ende}`, koerper });
    assert.deepEqual(antwort, { status: 404, koerper: { error: "not_found" } });
    assert.deepEqual(await zeile(db, call.id), { status: "active", failure_reason: null }, "der Anruf läuft nach der fremden Anfrage weiter");
    assert.equal(store.anrufHierBewacht(call.id), true, "Hermes bewacht den Anruf nach der fremden Anfrage weiter");

    steuereTestUhr({ art: "vorstellen", ms: NACH_ABLAUF_MS });
    const fristenWiederHolbar = await fristenHolenScheitert(t);
    await warteAuf(t, () => aufgelegt(carrierId));
    await fristenWiederHolbar();
    await store.schreibvorgaengeAbwarten();
    assert.deepEqual(await zeile(db, call.id), { status: "completed", failure_reason: CAP_FAILURE_REASON });
  });
}

const EL_EINGANG_PROFIL = "telnyx_inbound_el_convai";
const GEBUNDEN_AM = "2026-12-10T12:00:00.000Z";
const BRUECKE_AM = "2026-12-10T12:00:01.000Z";
const RUECKFALL_AM = "2026-12-10T12:00:03.000Z";
const BEENDET_AM = "2026-12-10T12:00:04.000Z";

async function fremderLaufenderAnruf(db, { id, carrierId }) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    await tx.query(
      `INSERT INTO call (id, tenant_id, stream_token, twilio_sid, direction, status, started_at, answered_at,
         provider, max_duration_s)
       VALUES ($1, $2, $3, $4, 'inbound', 'active', ${ISO_JETZT_SQL}, ${ISO_JETZT_SQL}, 'telnyx', $5)`,
      [id, MANDANT, `tok_${id}`, carrierId, HOECHSTDAUER_S],
    );
    await setzeFrist((text, werte) => tx.query(text, werte), { callId: id, art: "hoechstdauer", inZeit: "1 hour" });
  });
}

async function zeileLoeschenAufAndererInstanz(db, id) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    await tx.query("DELETE FROM call WHERE id = $1", [id]);
  });
}

async function bestaetigterEigenerAnruf() {
  const call = eigenerAnruf();
  await store.persistCall(call.id);
  return call;
}

const bewachteKennungen = () => store.bewachteAnrufe().map((eintrag) => eintrag.id);

test("Wache-Register (5): findet ein Schreiber die Zeile eines hier bestätigt angelegten Anrufs nicht mehr, ist er nicht mehr bewacht; ein anderer bewachter Anruf bleibt", async () => {
  const verschwunden = await bestaetigterEigenerAnruf();
  const bleibt = await bestaetigterEigenerAnruf();
  assert.equal(store.anrufHierBewacht(verschwunden.id), true);
  await zeileLoeschenAufAndererInstanz(db, verschwunden.id);
  assert.equal(await store.recordProviderCallResult(verschwunden.id, { summary: "Zusammenfassung ohne Zeile" }), null);
  assert.equal(store.anrufHierBewacht(verschwunden.id), false, "ein bestätigt angelegter Anruf ohne Zeile verlässt das Register");
  assert.equal(bewachteKennungen().includes(verschwunden.id), false);
  assert.equal(store.anrufHierBewacht(bleibt.id), true, "ein anderer eigener Anruf bleibt bewacht");
  assert.equal(bewachteKennungen().includes(bleibt.id), true);
  await store.endCallRecord(bleibt.id);
});

test("Wache-Register (6): ein über attachActiveCall angehängter Anruf gilt als bestätigt und verlässt das Register, wenn ein Kennungs-Schreiber seine Zeile nicht findet", async () => {
  const id = "call_wache_angehaengt";
  await fremderLaufenderAnruf(db, { id, carrierId: "CA_wache_angehaengt" });
  assert.equal((await store.attachActiveCall(id))?.id, id);
  assert.equal(store.anrufHierBewacht(id), true);
  await zeileLoeschenAufAndererInstanz(db, id);
  await store.recordCallControlId(id, "v3:cc_wache_angehaengt");
  assert.equal(store.anrufHierBewacht(id), false, "ein angehängter Anruf ohne Zeile ist nicht mehr bewacht");
  assert.equal(bewachteKennungen().includes(id), false);
});

test("Wache-Register (7): ein bestätigter Schreiber an einem nur gelesenen fremden Anruf gelingt und trägt ihn nicht ins Register ein", async () => {
  const id = "call_wache_fremd_geschrieben";
  await fremderLaufenderAnruf(db, { id, carrierId: "CA_wache_fremd_geschrieben" });
  assert.equal((await store.leseCall(id))?.id, id);
  await store.markAnswered(id);
  assert.equal(store.anrufHierBewacht(id), false);
  assert.equal(bewachteKennungen().includes(id), false);
});

test("Wache-Register (8): das Register führt Kostenprofil, Bindung, Brücke und Rückfall nach bestätigtem Schreiben nach und hält nur Felder der Feldliste", async () => {
  const call = await bestaetigterEigenerAnruf();
  const konversation = "conv_wache_nachgefuehrt";
  await store.recordCostProfile(call.id, EL_EINGANG_PROFIL);
  const bindung = store.bindInboundElConversation(call.id, { conversationId: konversation, nowIso: GEBUNDEN_AM, stand: await store.leseCall(call.id) });
  assert.equal(bindung.changed, true);
  await bindung.dauerhaft;
  const eintragNachBindung = () => store.bewachteAnrufe().find((eintrag) => eintrag.id === call.id);
  assert.equal(eintragNachBindung().elevenlabsConversationId, konversation, "die bestätigte Bindung steht im Register");
  await store.recordBridgedAt(call.id, BRUECKE_AM);
  await store.markInboundElFallback(call.id, RUECKFALL_AM);
  const eintrag = eintragNachBindung();
  assert.equal(eintrag.costProfile, EL_EINGANG_PROFIL);
  assert.equal(eintrag.bridgedAt, BRUECKE_AM);
  assert.equal(eintrag.elFallbackAt, RUECKFALL_AM);
  assert.equal(eintrag.tenantId, MANDANT);
  assert.equal(eintrag.to, ZIEL);
  assert.equal(eintrag.maxDurationS, HOECHSTDAUER_S);
  assert.equal(Object.hasOwn(eintrag, "goal"), false, "das Register hält kein Feld außerhalb der Feldliste");
  await store.endCallRecord(call.id);
});

test("Wache-Register (9): beendet diese Instanz einen Anruf über endCallRecord, beendeAnrufEinmal oder setCallEndedAt, ist er nicht mehr bewacht und die Zeile beendet", async () => {
  const ohneStatus = await bestaetigterEigenerAnruf();
  const einmal = await bestaetigterEigenerAnruf();
  const mitEnde = await bestaetigterEigenerAnruf();
  await store.endCallRecord(ohneStatus.id);
  assert.equal((await store.beendeAnrufEinmal(einmal.id, "failed", "busy"))?.id, einmal.id);
  await store.setCallEndedAt(mitEnde.id, "completed", BEENDET_AM);
  for (const call of [ohneStatus, einmal, mitEnde]) assert.equal(store.anrufHierBewacht(call.id), false);
  assert.deepEqual(await zeile(db, ohneStatus.id), { status: "completed", failure_reason: null }, "endCallRecord ohne Status beendet mit completed");
  assert.deepEqual(await zeile(db, einmal.id), { status: "failed", failure_reason: "busy" });
  assert.equal((await zeile(db, mitEnde.id)).status, "completed");
});

test("Wache-Register (10): löscht eraseTenantData einen Mandanten, verlässt dessen eigener Anruf das Register; ein Anruf eines anderen Mandanten bleibt bewacht und gebunden", async () => {
  const geloescht = store.createCall({ direction: "outbound", from: MANDANTEN_NUMMER, to: ZIEL, goal: "Test", tenantId: ZWEITER_MANDANT, provider: "telnyx", maxDurationS: HOECHSTDAUER_S });
  await store.persistCall(geloescht.id);
  const bleibt = await bestaetigterEigenerAnruf();
  assert.equal(store.anrufHierBewacht(geloescht.id), true);
  await store.eraseTenantData(ZWEITER_MANDANT);
  assert.equal(store.anrufHierBewacht(geloescht.id), false, "der Anruf des gelöschten Mandanten ist nicht mehr bewacht");
  assert.equal(bewachteKennungen().includes(geloescht.id), false);
  assert.equal(store.anrufHierBewacht(bleibt.id), true, "der Anruf eines anderen Mandanten bleibt bewacht");
  assert.equal((await store.leseCall(bleibt.id))?.id, bleibt.id, "der Anruf eines anderen Mandanten bleibt hier gebunden");
  await store.endCallRecord(bleibt.id);
});

test("Wache-Register (11): findet ein Schreiber die Zeile eines eigenen Anrufs mit noch unbestätigtem Anlegen nicht, bleibt er bewacht", async () => {
  const call = eigenerAnruf();
  await store.schreibvorgaengeAbwarten();
  await zeileLoeschenAufAndererInstanz(db, call.id);
  assert.equal(await store.recordProviderCallResult(call.id, { summary: "Zusammenfassung vor der Bestätigung" }), null);
  assert.equal(store.anrufHierBewacht(call.id), true, "eine fehlende Zeile bei unbestätigtem Anlegen trägt den eigenen Anruf nicht aus");
  assert.equal(bewachteKennungen().includes(call.id), true);
  await store.persistCall(call.id);
});

const SUCHE_KONVERSATION = "conv_wache_suche";

test("Wache-Register (12): die Anrufsuche des Speichers erkennt die gebundene Konversation eines hier bestätigt angelegten Anrufs", async () => {
  const call = await bestaetigterEigenerAnruf();
  await store.recordElevenlabsConversationId(call.id, SUCHE_KONVERSATION);
  assert.equal(await store.anderesAnrufMitKonversation("call_wache_suche_anderer", SUCHE_KONVERSATION), true, "die an den Anruf gebundene Konversation gilt für einen anderen Anruf als belegt");
  await store.endCallRecord(call.id);
});

test("Wache-Register (13): der Posteingang des Speichers liefert einen hier bestätigt angelegten Anruf mit Eintrag und markiert ihn als gesehen", async () => {
  const call = await bestaetigterEigenerAnruf();
  await store.markInboxEntry(call.id, true);
  const erster = await store.takeInboxEntries(MANDANT, { limit: 10, includeSeen: false });
  assert.equal(erster.entries.some((eintrag) => eintrag.call_id === call.id), true, "der Posteingang liefert den Anruf mit Eintrag");
  assert.equal(erster.marked >= 1, true);
  const zweiter = await store.takeInboxEntries(MANDANT, { limit: 10, includeSeen: false });
  assert.equal(zweiter.entries.some((eintrag) => eintrag.call_id === call.id), false, "ein gesehener Eintrag kommt nicht noch einmal");
  await store.endCallRecord(call.id);
});

test("Wache-Register (15): ein Registereintrag mit beendetem Status zählt nicht zu den bewachten Anrufen; ein laufender eigener Anruf schon", async () => {
  const beendet = await bestaetigterEigenerAnruf();
  const laufend = await bestaetigterEigenerAnruf();
  await beendeAufAndererInstanz(db, beendet.id);
  await store.markAnswered(beendet.id);
  assert.equal(bewachteKennungen().includes(beendet.id), false, "ein Eintrag mit beendetem Status gehört nicht zu bewachteAnrufe()");
  assert.equal(bewachteKennungen().includes(laufend.id), true, "ein laufender eigener Anruf gehört zu bewachteAnrufe()");
  await store.endCallRecord(laufend.id);
});
