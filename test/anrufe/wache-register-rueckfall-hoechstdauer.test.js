import { test, after } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import pg from "pg";
import { BASE_ENV } from "../helpers.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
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
const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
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
  });
}

const stoerung = { fristenLesen: false };
const aussenwelt = new EventEmitter();

function fristenLesenStoerbar(db) {
  return {
    query: (text, params) => {
      const istFristenLesen =
        String(text).includes("FROM anruf_frist") && String(text).includes("SKIP LOCKED") && JSON.stringify(params ?? []).includes('"hoechstdauer"');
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
      aussenwelt.emit("aenderung");
      return new Response("{}", { status: 200 });
    }
    throw new Error(`Testaufbau: Zugriff nach außen gesperrt (${methode} ${ziel.origin}${ziel.pathname})`);
  };
  return auflegen;
}

async function mandantAnlegen(speicher) {
  speicher.load().tenants.push({ id: MANDANT, status: "active", kycLevel: "card", ownerName: "Wache Rückfall", ...kontingentSaat() });
  speicher.save();
  await speicher.drainFlushes();
  const { legeNummernAn } = await import("../pg-helpers.js");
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
        paymentIntentId: null,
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
store = await import("../../src/store.js");
const { warteBis } = await import("../pg-helpers.js");
await store.oeffneSpeicher();
await mandantAnlegen(store);
const server = await serverImportieren();
after(() => {
  stoerung.fristenLesen = false;
  server.closeAllConnections();
  server.close();
});

const fristenFehler = () => fehlerzeilen.filter((zeile) => zeile.includes(FRISTEN_FEHLER)).length;

const warteAuf = (t, bedingung) => warteBis(t, { quellen: [aussenwelt] }, bedingung);

async function zweiFehltakteAbwarten(t) {
  const vorher = fristenFehler();
  stoerung.fristenLesen = true;
  await warteAuf(t, () => fristenFehler() >= vorher + FEHLTAKTE_ABWARTEN);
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
  await zweiFehltakteAbwarten(t);
  stoerung.fristenLesen = false;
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
  await zweiFehltakteAbwarten(t);
  stoerung.fristenLesen = false;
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
  await zweiFehltakteAbwarten(t);
  await warteAuf(t, () => aufgelegt(carrierId));
  stoerung.fristenLesen = false;
  await store.drainFlushes();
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
  await zweiFehltakteAbwarten(t);
  assert.equal(aufgelegt(callControlId), false, "vor answeredAt plus Höchstdauer beendet der Rückfall den Anruf nicht, auch wenn der Start länger zurückliegt");
  assert.equal((await zeile(db, call.id)).status, "active");
  steuereTestUhr({ art: "vorstellen", ms: VOR_DEM_ABHEBEN_MS });
  await warteAuf(t, () => aufgelegt(callControlId));
  stoerung.fristenLesen = false;
  await store.drainFlushes();
  assert.deepEqual(await zeile(db, call.id), { status: "completed", failure_reason: CAP_FAILURE_REASON });
});

const ZWEITER_MANDANT = "t_wache_loeschen";
const EL_EINGANG_PROFIL = "telnyx_inbound_el_convai";
const GEBUNDEN_AM = "2026-12-10T12:00:00.000Z";
const BRUECKE_AM = "2026-12-10T12:00:01.000Z";
const NACHLAUF_AM = "2026-12-10T12:00:02.000Z";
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
  assert.equal(await store.setzeZusammenfassung(verschwunden.id, "Zusammenfassung ohne Zeile"), null);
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

test("Wache-Register (8): das Register führt Kostenprofil, Bindung, Brücke, Nachlauf und Rückfall nach bestätigtem Schreiben nach und hält nur Felder der Feldliste", async () => {
  const call = await bestaetigterEigenerAnruf();
  const konversation = "conv_wache_nachgefuehrt";
  await store.recordCostProfile(call.id, EL_EINGANG_PROFIL);
  const bindung = store.bindInboundElConversation(call.id, { conversationId: konversation, nowIso: GEBUNDEN_AM, stand: await store.leseCall(call.id) });
  assert.equal(bindung.changed, true);
  await bindung.dauerhaft;
  const eintragNachBindung = () => store.bewachteAnrufe().find((eintrag) => eintrag.id === call.id);
  assert.equal(eintragNachBindung().elevenlabsConversationId, konversation, "die bestätigte Bindung steht im Register");
  await store.recordBridgedAt(call.id, BRUECKE_AM);
  await store.markInboundElNachlaufStarted(call.id, NACHLAUF_AM);
  await store.markInboundElFallback(call.id, RUECKFALL_AM);
  const eintrag = eintragNachBindung();
  assert.equal(eintrag.costProfile, EL_EINGANG_PROFIL);
  assert.equal(eintrag.bridgedAt, BRUECKE_AM);
  assert.equal(eintrag.elNachlaufStartedAt, NACHLAUF_AM);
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
  store.load().tenants.push({ id: ZWEITER_MANDANT, status: "active", kycLevel: "card", ownerName: "Wache Löschen" });
  store.save();
  await store.drainFlushes();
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
  await store.drainFlushes();
  await zeileLoeschenAufAndererInstanz(db, call.id);
  assert.equal(await store.setzeZusammenfassung(call.id, "Zusammenfassung vor der Bestätigung"), null);
  assert.equal(store.anrufHierBewacht(call.id), true, "eine fehlende Zeile bei unbestätigtem Anlegen trägt den eigenen Anruf nicht aus");
  assert.equal(bewachteKennungen().includes(call.id), true);
  await store.persistCall(call.id);
});

const SUCHE_KONVERSATION = "conv_wache_suche";

test("Wache-Register (12): die Anrufsuche des Speichers liefert einen hier bestätigt angelegten Anruf des Mandanten und erkennt seine gebundene Konversation", async () => {
  const call = await bestaetigterEigenerAnruf();
  await store.recordElevenlabsConversationId(call.id, SUCHE_KONVERSATION);
  const anrufe = await store.anrufeDesMandanten(MANDANT);
  assert.equal(anrufe.some((anruf) => anruf.id === call.id), true, "anrufeDesMandanten liefert den bestätigt angelegten Anruf aus der Datenbank");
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

test("Wache-Register (14): lädt der Speicher seinen Zustand neu (init), ist kein zuvor bewachter eigener Anruf mehr bewacht", async () => {
  const call = await bestaetigterEigenerAnruf();
  assert.equal(store.anrufHierBewacht(call.id), true);
  await store.zustandNachladen();
  assert.equal(store.anrufHierBewacht(call.id), false, "init leert das Wache-Register");
  assert.equal(bewachteKennungen().includes(call.id), false);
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

const ENTBINDEN_MANDANT = "t_wache_entbinden";

test("Wache-Register (16): löscht eraseTenantData den Anruf eines Mandanten aus der Kopie, zählt ihn der Rückfall-Zähler aus dem zuletzt gelesenen Stand der Datenbank, solange das nächste Lesen läuft", async () => {
  store.load().tenants.push({ id: ENTBINDEN_MANDANT, status: "active", kycLevel: "card", ownerName: "Wache Entbinden" });
  store.save();
  await store.drainFlushes();
  const call = store.createCall({ direction: "outbound", from: MANDANTEN_NUMMER, to: ZIEL, goal: "Test", tenantId: ENTBINDEN_MANDANT, provider: "telnyx", maxDurationS: HOECHSTDAUER_S });
  await store.persistCall(call.id);
  const zuletztGelesen = await store.activeCallsForSql(ENTBINDEN_MANDANT);
  assert.equal(zuletztGelesen.some((anruf) => anruf.id === call.id), true);
  await store.eraseTenantData(ENTBINDEN_MANDANT);
  const naechstesLesen = store.activeCallsForSql(ENTBINDEN_MANDANT);
  const gezaehlt = store.activeCallsFor(ENTBINDEN_MANDANT).map((anruf) => anruf.id);
  await naechstesLesen;
  assert.deepEqual(gezaehlt, [call.id], "ein aus der Kopie entfernter Anruf gilt nicht mehr als hier gebunden und zählt aus dem zuletzt gelesenen Stand, solange das nächste Lesen läuft");
});
