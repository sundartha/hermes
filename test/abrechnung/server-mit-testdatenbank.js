import { after } from "node:test";
import http from "node:http";
import { EventEmitter, once } from "node:events";
import { createHash } from "node:crypto";
import pg from "pg";
import { BASE_ENV, EL_INBOUND_ACCESS_BOOT_ENV, EL_OUTBOUND_ZUGANG_BOOT_ENV, DOMESTIC_TEST_NUMBER, OWNER_TEST_NUMBER, STRIPE_BOOT_ENV, tempDataDir } from "../helpers.js";
import { aufraeumenVormerken, vorlage } from "../pglite-helfer.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { pgliteAenderungen } from "../gemeinsam/pglite-instanz.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";

export const BETREIBER_MAIL = "betreiber@kv2.invalid";
export const LOGIN_SUB = "kv2-betreiber";
const BREVO_VERSAND = "https://api.brevo.com/v3/smtp/email";
const BREVO_KONTO = "https://api.brevo.com/v3/account";
const WORKOS_BASIS = "https://workos.kv2.invalid";
const LOKAL = "http://127.0.0.1:";
const TELNYX_BASIS = "https://telnyx.kv2.invalid";
const TELNYX_VERBINDUNG = "kv2-verbindung";
const TELNYX_ANRUFSTART = `${TELNYX_BASIS}/v2/texml/calls/${TELNYX_VERBINDUNG}`;
const EL_BASIS = "https://elevenlabs.kv2.invalid";
const EL_ANRUFSTART = `${EL_BASIS}/v1/convai/sip-trunk/outbound-call`;
const HTTP_FORBIDDEN = 403;
const HTTP_OK = 200;
const EL_TTS_PFAD = `${EL_BASIS}/v1/text-to-speech/`;
const ABGELEHNTE_STARTS = new Set([TELNYX_ANRUFSTART, EL_ANRUFSTART, `${TELNYX_BASIS}/v2/calls`]);
const VORSPANN_AUDIO_BYTES = 200_000;
const VORSPANN_BELEG_ZEITPUNKT = "2026-09-15T08:00:00.000Z";
const FINGERABDRUCK_ZEICHEN = 16;
const UNBELEGT_BEENDET_VOR_MINUTEN = 200;
const MS_JE_MINUTE = 60_000;
const ANFRAGE_FRIST_MS = 5000;
export const START_FRIST_MS = 15000;
const AUFWAERM_ZIEL = "+4917312345680";
const EREIGNIS_AENDERUNG = "aenderung";

function umgebungSetzen(alarmPostfach) {
  process.env.NODE_ENV = BASE_ENV.NODE_ENV;
  process.env.PORT = BASE_ENV.PORT;
  process.env.DATA_DIR = tempDataDir();
  process.env.ANTHROPIC_API_KEY = BASE_ENV.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_BASE_URL = BASE_ENV.ANTHROPIC_BASE_URL;
  process.env.PUBLIC_URL = BASE_ENV.PUBLIC_URL;
  process.env.METRICS_ENABLED = BASE_ENV.METRICS_ENABLED;
  process.env.SKIP_TWILIO_SIGNATURE_CHECK = BASE_ENV.SKIP_TWILIO_SIGNATURE_CHECK;
  process.env.COST_TRUING_REQUIRED_RECORD_TYPES = BASE_ENV.COST_TRUING_REQUIRED_RECORD_TYPES;
  process.env.ELEVENLABS_API_BASE = BASE_ENV.ELEVENLABS_API_BASE;
  process.env.MINUTEN_STARTER = BASE_ENV.MINUTEN_STARTER;
  process.env.MINUTEN_PRO = BASE_ENV.MINUTEN_PRO;
  Object.assign(process.env, EL_INBOUND_ACCESS_BOOT_ENV, EL_OUTBOUND_ZUGANG_BOOT_ENV);
  for (const [name, wert] of Object.entries(STRIPE_BOOT_ENV)) process.env[name] ??= wert;
  Object.assign(process.env, pgSpeicherUmgebung("postgres://kv2-attrappe.invalid/hermes"));
  process.env.SESSION_SECRET = "kv2-test-signierwert";
  process.env.WORKOS_API_BASE = WORKOS_BASIS;
  process.env.ADMIN_EMAILS = BETREIBER_MAIL;
  process.env.BREVO_API_KEY = "kv2-brevo-attrappe";
  process.env.MAIL_FROM = "alarm@kv2.invalid";
  process.env.PLATFORM_ALERT_MAIL_TO = alarmPostfach;
  process.env.PLATFORM_ALERT_SMS_TO = "";
  process.env.PLATFORM_SPEND_WARN_PERCENT ??= BASE_ENV.PLATFORM_SPEND_WARN_PERCENT;
  process.env.OUTAGE_ALERT_WINDOW_MS = BASE_ENV.OUTAGE_ALERT_WINDOW_MS;
}

function telnyxLehntAnrufstartAb() {
  process.env.TELNYX_API_KEY = "KEYtest-secret";
  process.env.TELNYX_CONNECTION_ID = TELNYX_VERBINDUNG;
  process.env.TELNYX_API_BASE = TELNYX_BASIS;
  process.env.ELEVENLABS_API_BASE = EL_BASIS;
}

function vorspannLehntWahlAb(aktiv) {
  vorspannAktiv = aktiv;
  if (!aktiv) return;
  process.env.TELNYX_API_KEY = "KEYtest-secret";
  process.env.TELNYX_CONNECTION_ID = TELNYX_VERBINDUNG;
  process.env.TELNYX_API_BASE = TELNYX_BASIS;
  process.env.TELNYX_CALL_CONTROL_APP_ID = "cc_app_kv2";
  process.env.ELEVENLABS_API_BASE = EL_BASIS;
  process.env.ELEVENLABS_API_KEY = "kv2-el-schluessel";
  process.env.ELEVENLABS_AGENT_ID = "agent_kv2";
  process.env.ELEVENLABS_INBOUND_ENABLED = "true";
  process.env.ELEVENLABS_INBOUND_SCOPE = "registrierte_dids";
}

export const vorspannBelegFelder = () => ({
  elInboundTrunkBelegtAt: VORSPANN_BELEG_ZEITPUNKT,
  elInboundTrunkZugangFp: createHash("sha256")
    .update(EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER)
    .digest("hex")
    .slice(0, FINGERABDRUCK_ZEICHEN),
});

const vorspannNummerFelder = () => (vorspannAktiv ? vorspannBelegFelder() : {});

function sqlName(name) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Testaufbau: ungültiger Rollen- oder Datenbankname ${String(name)}`);
  return `"${name}"`;
}

const appRolleMit = ({ appRolleErstelltRollen }) =>
  appRolleErstelltRollen ? { appRolle: "kv2_app_rollenrecht", rollenrecht: "CREATEROLE" } : { appRolle: "kv2_app", rollenrecht: "NOCREATEROLE" };

async function rechteVorbereiten(db, appRolle, { zusatzRollen, appRolleDatenbankAnlegen, appRolleVerwaltetZusatzRollen }) {
  const anweisungen = zusatzRollen.map((rolle) => `CREATE ROLE ${sqlName(rolle)} NOLOGIN NOSUPERUSER NOBYPASSRLS;`);
  if (appRolleDatenbankAnlegen) {
    const { rows } = await db.query("SELECT current_database() AS name");
    anweisungen.push(`GRANT CREATE ON DATABASE ${sqlName(rows[0].name)} TO ${appRolle};`);
  }
  if (appRolleVerwaltetZusatzRollen) {
    anweisungen.push(...zusatzRollen.map((rolle) => `GRANT ${sqlName(rolle)} TO ${appRolle} WITH ADMIN OPTION;`));
  }
  return anweisungen.join("\n");
}

export async function datenbankOhneSonderrechte(storeHolen, rechte) {
  const anlegen = aufraeumenVormerken(storeHolen);
  const db = await anlegen(await vorlage("leer", async () => {}, []));
  const { appRolle, rollenrecht } = appRolleMit(rechte);
  await db.exec(`CREATE ROLE ${appRolle} NOSUPERUSER NOBYPASSRLS ${rollenrecht};
    GRANT CREATE, USAGE ON SCHEMA public TO ${appRolle};`);
  const zusaetzlich = await rechteVorbereiten(db, appRolle, rechte);
  if (zusaetzlich) await db.exec(zusaetzlich);
  await db.exec(`SET ROLE ${appRolle};`);
  return db;
}

export const laufClients = [];
let ohneStartanrufAktiv = false;
let vorspannAktiv = false;

async function nummerAnlegen(db, nummer) {
  const { legeNummernAn } = await import("../pg-helpers.js");
  await db.transaction((transaktion) => legeNummernAn(transaktion, { numbers: [nummer] }));
}

const startnummer = (tenantId) => ({ id: "num_kv2", ...OWNER_TEST_NUMBER, tenantId, status: "active", providerNumberId: null, ...vorspannNummerFelder() });

async function nummerOhneAnrufAnlegen(store, db) {
  const [ersterMandant] = store.load().tenants;
  await nummerAnlegen(db, startnummer(ersterMandant.id));
}

function vorMinutenIso(nowMs, minuten) {
  return new Date(nowMs - minuten * MS_JE_MINUTE).toISOString();
}

async function unbelegtenAnrufAnlegen(store, db) {
  if (ohneStartanrufAktiv) return nummerOhneAnrufAnlegen(store, db);
  const nowMs = Date.now();
  const call = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
  call.status = "completed";
  call.answeredAt = vorMinutenIso(nowMs, UNBELEGT_BEENDET_VOR_MINUTEN + 1);
  call.endedAt = vorMinutenIso(nowMs, UNBELEGT_BEENDET_VOR_MINUTEN);
  call.callControlId = "cc_1";
  await store.persistCall(call.id);
  await nummerAnlegen(db, startnummer(call.tenantId));
  await store.markBilled(call.id);
  await store.drainFlushes();
}

const BYTEA_TYP = 17;

function byteaAlsBuffer(ergebnis) {
  const byteaSpalten = (ergebnis.fields ?? []).flatMap((feld, stelle) => (feld.dataTypeID === BYTEA_TYP ? [{ name: feld.name, stelle }] : []));
  for (const zeile of byteaSpalten.length > 0 ? ergebnis.rows : []) {
    for (const { name, stelle } of byteaSpalten) {
      const schluessel = Array.isArray(zeile) ? stelle : name;
      const wert = zeile[schluessel];
      if (wert instanceof Uint8Array && !Buffer.isBuffer(wert)) zeile[schluessel] = Buffer.from(wert.buffer, wert.byteOffset, wert.byteLength);
    }
  }
  return ergebnis;
}

function abfrageAn(db) {
  return async (text, params) => {
    if (params !== undefined) return byteaAlsBuffer(await db.query(text, params));
    const ergebnisse = await db.exec(text);
    return byteaAlsBuffer(ergebnisse.at(-1) ?? { rows: [] });
  };
}

function clientAufPglite(db) {
  const angelegt = [];
  pg.Client = class PgliteClient extends EventEmitter {
    constructor(optionen) {
      super();
      this.optionen = optionen;
      angelegt.push(this);
    }

    async connect() {}

    query = abfrageAn(db);

    async end() {}
  };
  return angelegt;
}

function kennzahlenAufbauen(db, { clientBruecke, kennzahlenAdresse = "", unterKennzahlenLeser = false, ohneStartanruf = false }) {
  if (clientBruecke) laufClientsVerfolgen(db, unterKennzahlenLeser);
  if (kennzahlenAdresse) process.env.KENNZAHLEN_DATABASE_URL = kennzahlenAdresse;
  ohneStartanrufAktiv = ohneStartanruf;
}

function laufClientsVerfolgen(db, unterKennzahlenLeser) {
  const Basis = pg.Client;
  pg.Client = class LaufClient extends Basis {
    constructor(optionen) {
      super(optionen);
      laufClients.push(this);
      if (unterKennzahlenLeser) this.query = (text, params) => leserAbfrage(db, text, params);
    }
  };
}

function leserAbfrage(db, text, params) {
  return db.transaction(async (transaktion) => {
    await transaktion.exec("SET LOCAL ROLE kennzahlen_leser");
    return abfrageAn(transaktion)(text, params);
  });
}

function sitzungsSperre() {
  let frei = Promise.resolve();
  return async function ausleihen() {
    const vorgaenger = frei;
    let freigeben;
    frei = new Promise((erfuellen) => {
      freigeben = erfuellen;
    });
    await vorgaenger;
    return freigeben;
  };
}

async function inAusleihe(ausleihen, arbeit) {
  const freigeben = await ausleihen();
  try {
    return await arbeit();
  } finally {
    freigeben();
  }
}

const HINTER_SPERRE = new Set(["query", "exec", "transaction"]);

function zwischenAusleihen(db, ausleihen) {
  return new Proxy(db, {
    get(ziel, name) {
      const wert = Reflect.get(ziel, name, ziel);
      if (typeof wert !== "function") return wert;
      if (!HINTER_SPERRE.has(name)) return wert.bind(ziel);
      return (...argumente) => inAusleihe(ausleihen, () => wert.apply(ziel, argumente));
    },
    set(_ziel, name) {
      throw new Error(`Testaufbau: db ist die eigene Verbindung des Tests, ${String(name)} zu ersetzen erreicht Hermes nicht. Fehler für Hermes über pg.Pool.prototype.connect einspielen.`);
    },
  });
}

export function poolAufPglite(db, { exklusiv = true, ausleihen = sitzungsSperre() } = {}) {
  const angelegt = [];
  const abfrage = abfrageAn(db);
  pg.Pool = class PglitePool extends EventEmitter {
    waitingCount = 0;
    totalCount = 0;

    constructor(optionen) {
      super();
      this.optionen = optionen;
      angelegt.push(this);
    }

    async connect() {
      if (!exklusiv) return { query: abfrage, release() {} };
      return { query: abfrage, release: await ausleihen() };
    }

    async end() {}
  };
  return angelegt;
}

const EINGANG_ADRESSE = "https://eingang.kv2.betterstack.com/hook";

export function aussenweltAbfangen(testPostfach, vorfaelle, ereignisse) {
  const echtesFetch = globalThis.fetch;
  const ablegen = (ablage, eintrag) => {
    ablage.push(eintrag);
    ereignisse?.emit(EREIGNIS_AENDERUNG, "aussenwelt");
  };
  globalThis.fetch = async (url, optionen = {}) => {
    const ziel = String(url);
    if (ziel === BREVO_VERSAND) {
      ablegen(testPostfach, JSON.parse(optionen.body));
      return new Response("{}", { status: 201 });
    }
    if (ziel === EINGANG_ADRESSE) {
      ablegen(vorfaelle, JSON.parse(optionen.body));
      return new Response(null, { status: 200 });
    }
    if (ziel === BREVO_KONTO) return new Response("{}", { status: 200 });
    if (ABGELEHNTE_STARTS.has(ziel)) return new Response("{}", { status: HTTP_FORBIDDEN });
    if (ziel.startsWith(EL_TTS_PFAD)) return new Response(Buffer.alloc(VORSPANN_AUDIO_BYTES, 1), { status: HTTP_OK, headers: { "content-type": "audio/mpeg" } });
    if (ziel === `${WORKOS_BASIS}/user_management/authenticate`) {
      const user = { id: LOGIN_SUB, email: BETREIBER_MAIL, email_verified: true };
      return new Response(JSON.stringify({ user }), { status: 200 });
    }
    if (!ziel.startsWith(LOKAL)) throw new Error(`Testaufbau: Zugriff nach außen gesperrt (${ziel})`);
    return echtesFetch(url, {
      ...optionen,
      signal: AbortSignal.any([AbortSignal.timeout(START_FRIST_MS), ...(optionen.signal ? [optionen.signal] : [])]),
    });
  };
}

function mitFrist(versprechen, fristMs, was) {
  const signal = AbortSignal.timeout(fristMs);
  const abgelaufen = new Promise((_erfuellen, ablehnen) => {
    signal.addEventListener("abort", () => ablehnen(new Error(`${was} nicht innerhalb von ${fristMs} ms`)), { once: true });
  });
  return Promise.race([versprechen, abgelaufen]);
}

export async function serverImportieren() {
  let server = null;
  const echtesListen = http.Server.prototype.listen;
  http.Server.prototype.listen = function listenMitzeichnen(...args) {
    if (args[0] !== 0) throw new Error(`Testaufbau: Server soll auf einem freien Port (0) lauschen, bekommt ${String(args[0])}`);
    server = this;
    return echtesListen.apply(this, args);
  };
  try {
    await mitFrist(import("../../src/server.js"), START_FRIST_MS, "Serverstart");
  } finally {
    http.Server.prototype.listen = echtesListen;
  }
  if (server === null) throw new Error("Testaufbau: Serverstart hat keinen Server geöffnet");
  if (server.listening) return server;
  await mitFrist(once(server, "listening"), START_FRIST_MS, "Serverstart");
  return server;
}

function cookiesAus(antwort) {
  return antwort.headers.getSetCookie().map((zeile) => zeile.split(";")[0]);
}

export async function starteHermesMitPglite(optionen) {
  const start = await hermesAufbauen(optionen).then((hermes) => ({ hermes }), (startfehler) => ({ startfehler }));
  return function laufendesHermes() {
    if (start.startfehler) throw start.startfehler;
    return start.hermes;
  };
}

const ERNEUTE_STORE_STARTS = [
  () => import("../../src/store.js?schema-erneut-1").then(oeffneSpeicherAn),
  () => import("../../src/store.js?schema-erneut-2").then(oeffneSpeicherAn),
  () => import("../../src/store.js?schema-erneut-3").then(oeffneSpeicherAn),
  () => import("../../src/store.js?schema-erneut-4").then(oeffneSpeicherAn),
];

async function anrufwegAufwaermen(aktiv, { anmelden, betreiberDarfAnrufen, aufwaermen }) {
  if (!aktiv) return null;
  await anmelden();
  await betreiberDarfAnrufen();
  const antwort = await aufwaermen("/api/calls", {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-identity": LOGIN_SUB },
    body: JSON.stringify({ to: AUFWAERM_ZIEL, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });
  await antwort.arrayBuffer();
  return antwort.status;
}

function aenderungenBuendeln() {
  const ereignisse = new EventEmitter();
  const weitergeben = (quelle) => ereignisse.emit(EREIGNIS_AENDERUNG, quelle);
  pgliteAenderungen.on(EREIGNIS_AENDERUNG, weitergeben);
  after(() => pgliteAenderungen.off(EREIGNIS_AENDERUNG, weitergeben));
  return ereignisse;
}

function protokollWege(db, ereignisse) {
  async function warteBis(t, bedingung, weitereQuellen = []) {
    const { warteBis: warteUeberQuellen } = await import("../pg-helpers.js");
    return warteUeberQuellen(t, { quellen: [ereignisse, ...weitereQuellen] }, bedingung);
  }

  async function protokollTreffer(action, passt) {
    const { rows } = await db.query("SELECT tenant_id, actor_sub, detail FROM audit_log WHERE action = $1 ORDER BY id", [action]);
    return rows.filter(passt);
  }

  async function warteAufProtokoll(action, passt = () => true, t = undefined) {
    return warteBis(t, async () => {
      const treffer = await protokollTreffer(action, passt);
      return treffer.length > 0 && treffer;
    });
  }

  return { warteBis, warteAufProtokoll };
}

async function hermesAufbauen({
  alarmPostfach,
  anrufstartAbgelehnt = false,
  vorspannWahlAbgelehnt,
  eingang = false,
  zusatzRollen = [],
  appRolleDatenbankAnlegen = false,
  appRolleVerwaltetZusatzRollen = false,
  appRolleErstelltRollen,
  clientBruecke = false,
  ...kennzahlenOptionen
}) {
  const testPostfach = [];
  const vorfaelle = [];
  const ereignisse = aenderungenBuendeln();
  let server = null;
  let store = null;
  after(() => {
    server?.closeAllConnections();
    server?.close();
  });
  umgebungSetzen(alarmPostfach);
  if (eingang) process.env.BETTERSTACK_ALERT_URL = EINGANG_ADRESSE;
  if (anrufstartAbgelehnt) telnyxLehntAnrufstartAb();
  vorspannLehntWahlAb(vorspannWahlAbgelehnt);
  const rechte = { zusatzRollen, appRolleDatenbankAnlegen, appRolleVerwaltetZusatzRollen, appRolleErstelltRollen };
  const sitzung = await datenbankOhneSonderrechte(() => store, rechte);
  const ausleihen = sitzungsSperre();
  poolAufPglite(sitzung, { ausleihen });
  if (clientBruecke) clientAufPglite(sitzung);
  kennzahlenAufbauen(sitzung, { clientBruecke, ...kennzahlenOptionen });
  const db = zwischenAusleihen(sitzung, ausleihen);
  aussenweltAbfangen(testPostfach, vorfaelle, ereignisse);
  store = await import("../../src/store.js").then(oeffneSpeicherAn);
  await unbelegtenAnrufAnlegen(store, db);
  server = await serverImportieren();
  const basis = `http://127.0.0.1:${server.address().port}`;

  function anfrage(pfad, optionen = {}) {
    return abrufMitFrist(`${basis}${pfad}`, { ...optionen, signal: AbortSignal.timeout(ANFRAGE_FRIST_MS) });
  }

  function aufwaermen(pfad, optionen = {}) {
    return abrufMitFrist(`${basis}${pfad}`, optionen, { wartezeitMs: START_FRIST_MS });
  }

  async function anmelden() {
    const start = await anfrage("/auth/login", { redirect: "manual" });
    const weiterleitung = new URL(start.headers.get("location"));
    const state = weiterleitung.searchParams.get("state");
    const rueckruf = await anfrage(`/auth/callback?code=kv2-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie: cookiesAus(start).join("; ") },
      redirect: "manual",
    });
    return { rueckruf, sessionCookie: cookiesAus(rueckruf).find((cookie) => cookie.startsWith("__Host-session=")) };
  }

  const { warteBis, warteAufProtokoll } = protokollWege(db, ereignisse);

  async function betreiberDarfAnrufen() {
    const tenantId = await store.mandantZuAnmeldung(LOGIN_SUB);
    const state = store.load();
    const tenant = state.tenants.find((eintrag) => eintrag.id === tenantId);
    const kontingent = kontingentSaat();
    await db.query(
      "UPDATE tenant SET status = 'active', owner_name = $2, stripe_plan_slug = $3, stripe_current_period_start = $4 WHERE id = $1",
      [tenantId, "Kai Betreiber", kontingent.stripePlanSlug, kontingent.stripeCurrentPeriodStart],
    );
    Object.assign(tenant, { status: "active", ownerName: "Kai Betreiber", ...kontingent });
    await store.setProfile(tenantId, { ...planProfileFor("starter") });
    const { numbers } = await store.nummernbildVon(tenantId);
    if (!numbers.some((nummer) => nummer.id === "num_kv2_betreiber"))
      await nummerAnlegen(db, { id: "num_kv2_betreiber", ...DOMESTIC_TEST_NUMBER, tenantId, status: "active", providerNumberId: null, providerAgentPhoneNumberId: "phnum_kv2_betreiber", ...vorspannNummerFelder() });
    store.save();
    await store.setKycLevel(tenantId, "card");
    await store.drainFlushes();
    return tenantId;
  }

  let schemaLaeufe = 0;
  async function schemaErneutAnwenden() {
    const frischerStore = ERNEUTE_STORE_STARTS[schemaLaeufe];
    if (!frischerStore) throw new Error(`Testaufbau: Schema lässt sich höchstens ${ERNEUTE_STORE_STARTS.length}-mal erneut anwenden`);
    schemaLaeufe += 1;
    await mitFrist(frischerStore(), START_FRIST_MS, "Schema erneut anwenden");
  }

  function neuerClient() {
    if (!clientBruecke) throw new Error("Testaufbau: neuerClient braucht die Option clientBruecke");
    return new pg.Client({ connectionString: process.env.DATABASE_URL });
  }

  const aufwaermStatus = await anrufwegAufwaermen(kennzahlenOptionen.anrufwegWaermen, { anmelden, betreiberDarfAnrufen, aufwaermen });

  return { db, appRolle: appRolleMit(rechte).appRolle, testPostfach, vorfaelle, ereignisse, warteBis, aufwaermStatus, anfrage, aufwaermen, anmelden, warteAufProtokoll, betreiberDarfAnrufen, schemaErneutAnwenden, neuerClient };
}
