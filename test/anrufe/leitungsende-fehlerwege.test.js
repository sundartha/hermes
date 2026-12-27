import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { elInboundInitSpawnEnv, isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ELEVENLABS_AUFLEGEN_SCHLUESSEL, TELNYX_AUFLEGEN_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { CONVERSATION_DONE_WITH_ANALYSIS, CONVERSATION_IN_PROGRESS } from "../fixtures/elevenlabs-conversations.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";
import { starteAttrappe } from "./attrappen-server.js";
import { auflegewunschSpeichernScheitert, endeSchreibenScheitert } from "./datenbank-stoerung.js";

const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const HTTP_OK = 200;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_SERVER_FEHLER = 500;
const HTTP_NICHT_ERREICHBAR = 503;
const AUDIO_BYTES = 200_000;
const MS_JE_MINUTE = 60_000;
const WAHL_PFAD = "/v2/calls";
const TEXML_ANRUF = "/Calls/";
const GESPRAECH_PFAD = "/v1/convai/conversations/";
const ERGEBNIS_ABSTAND_MS = 3_000;
const TAKT_MS = 50;
const ERNEUT_MS = 3_000;
const EL_FRIST_MS = 60_000;
const TOLERANZ_MS = 1_000;
const STILLE_MS = 2 * TAKT_MS + 1_000;
const STOERUNG_MS = 8_000;
const ENDE_NACH_AUFGELEGT_HOECHSTENS_MS = 3_500;
const ENDE_SPAETESTENS_MS = 4 * ERNEUT_MS + 5_000;
const NACH_NEUSTART_SPAETESTENS_MS = 70_000;
const RUHE_NACH_BESTAETIGUNG_MS = 4 * ERNEUT_MS;
const LANGE_HOECHSTDAUER_S = 1_800;
const LAEUFT_SEIT_S = 90;

const SCHON_BEENDET = Object.freeze({ status: HTTP_NICHT_VERARBEITBAR, code: "90018" });
const ANGENOMMEN = Object.freeze({ status: HTTP_OK });
const SCHEITERT = Object.freeze({ status: HTTP_SERVER_FEHLER, code: "10007" });

const BETREIBER = seedCall().tenantId;

const OHNE_ZUSTAND = seedCall({
  id: "call_9173_ohne_zustand",
  provider: "telnyx",
  costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  status: "active",
  callControlId: "cc_9173_ohne_zustand",
  elCallControlId: "cc_9173_ohne_zustand_el",
  startedAt: isoVor(LAEUFT_SEIT_S),
  answeredAt: isoVor(LAEUFT_SEIT_S),
  maxDurationS: LANGE_HOECHSTDAUER_S,
});

const MS_GENAU = seedCall({
  id: "call_9173_ms_genau",
  provider: "telnyx",
  costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  status: "active",
  callControlId: "cc_9173_ms_genau",
  elCallControlId: "cc_9173_ms_genau_el",
  startedAt: isoVor(LAEUFT_SEIT_S),
  answeredAt: isoVor(LAEUFT_SEIT_S),
  maxDurationS: LANGE_HOECHSTDAUER_S,
});

const OHNE_ZUSTAND_GESTOERT = seedCall({
  id: "call_9173_ohne_zustand_gestoert",
  provider: "telnyx",
  costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  status: "active",
  callControlId: "cc_9173_ohne_zustand_gestoert",
  elCallControlId: "cc_9173_ohne_zustand_gestoert_el",
  startedAt: isoVor(LAEUFT_SEIT_S),
  answeredAt: isoVor(LAEUFT_SEIT_S),
  maxDurationS: LANGE_HOECHSTDAUER_S,
});

const EINGEHEND_TEXML = seedCall({
  id: "call_9173_texml",
  provider: "telnyx",
  direction: "inbound",
  status: "active",
  twilioSid: "CA_9173_texml",
  startedAt: isoVor(LAEUFT_SEIT_S),
  answeredAt: isoVor(LAEUFT_SEIT_S),
  maxDurationS: LANGE_HOECHSTDAUER_S,
});

const umgebung = {};
const telnyx = { auflegen: [], texml: [], antworten: new Map() };

const GESAGT = "Donnerstag um zehn Uhr passt mir gut";
const AUS_DEM_GESPRAECH = "Der Termin am Donnerstag um zehn Uhr steht.";
const NUR_EROEFFNUNG = "Es wurde nur der Eroeffnungssatz gesprochen.";
const GESPRAECH_DOPPELT = "Das Gespraech steht mehrfach im Transkript.";
const elevenLabs = { fertig: new Set() };

function fasseZusammen(gelesen) {
  const wieOft = gelesen.split(GESAGT).length - 1;
  if (wieOft === 0) return NUR_EROEFFNUNG;
  return wieOft === 1 ? AUS_DEM_GESPRAECH : GESPRAECH_DOPPELT;
}

const gespraechVon = (callId) => `conv_${callId}`;

function gespraechsstand(pfad) {
  const kennung = decodeURIComponent(pfad.slice(GESPRAECH_PFAD.length).split("?")[0]);
  if (!elevenLabs.fertig.has(kennung)) return { ...CONVERSATION_IN_PROGRESS, conversation_id: kennung };
  return {
    ...CONVERSATION_DONE_WITH_ANALYSIS,
    conversation_id: kennung,
    transcript: [{ role: "user", message: GESAGT }, { role: "agent", message: "Vielen Dank, ich richte es aus." }],
  };
}

const leseRumpf = async (anfrage) => {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  return Buffer.concat(teile).toString();
};

const json = (antwort, status, rumpf) => {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(JSON.stringify(rumpf));
};

const calleeVon = (callId) => `cc_callee_${callId}`;
const elVon = (callId) => `cc_el_${callId}`;
const befehleFuer = (liste, leitung) => liste.filter((eintrag) => eintrag.leitung === leitung);

function beantworteAuflegen(antwort, pfad) {
  const leitung = decodeURIComponent(pfad.split("/")[3]);
  telnyx.auflegen.push({ leitung });
  const naechste = telnyx.antworten.get(leitung)?.(befehleFuer(telnyx.auflegen, leitung).length) ?? ANGENOMMEN;
  if (naechste.status === HTTP_OK) return json(antwort, HTTP_OK, { data: { result: "ok" } });
  return json(antwort, naechste.status, { errors: [{ code: naechste.code, title: "Fehler" }] });
}

function beantworteTexml(antwort, pfad) {
  const [ohneAbfrage] = pfad.split("?");
  const leitung = decodeURIComponent(ohneAbfrage.slice(ohneAbfrage.indexOf(TEXML_ANRUF) + TEXML_ANRUF.length));
  telnyx.texml.push({ leitung });
  return json(antwort, HTTP_OK, { sid: leitung, status: "in-progress" });
}

function beantworteWahl(antwort, rumpf) {
  const befehl = JSON.parse(rumpf).command_id;
  const callId = befehl.replace(/^vorspann-/, "").replace(/-el$/, "");
  const leitung = befehl.endsWith("-el") ? elVon(callId) : calleeVon(callId);
  return json(antwort, HTTP_OK, { data: { call_control_id: leitung } });
}

async function beantworte(anfrage, antwort) {
  const rumpf = await leseRumpf(anfrage);
  if (anfrage.url.startsWith("/v1/text-to-speech/")) {
    antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return antwort.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  if (anfrage.url.startsWith(GESPRAECH_PFAD)) return json(antwort, HTTP_OK, gespraechsstand(anfrage.url));
  if (anfrage.url === WAHL_PFAD) return beantworteWahl(antwort, rumpf);
  if (anfrage.url.endsWith("/actions/hangup")) return beantworteAuflegen(antwort, anfrage.url);
  const texml = anfrage.url.includes(TEXML_ANRUF);
  if (texml && anfrage.method === "GET") return json(antwort, HTTP_OK, { status: "in-progress" });
  if (texml) return beantworteTexml(antwort, anfrage.url);
  return json(antwort, HTTP_OK, { data: { result: "ok" } });
}

before(async () => {
  umgebung.attrappe = await starteAttrappe(beantworte);
  umgebung.modell = await starteGelingendesZusammenfassungsModell(fasseZusammen);
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv("agent_9173"),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_9173",
    ELEVENLABS_API_KEY: ELEVENLABS_AUFLEGEN_SCHLUESSEL,
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_9173",
    ELEVENLABS_RESULT_POLL_MS: String(ERGEBNIS_ABSTAND_MS),
    ANTHROPIC_BASE_URL: umgebung.modell.url,
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: TELNYX_AUFLEGEN_SCHLUESSEL,
    TELNYX_CONNECTION_ID: "conn_9173",
    TELNYX_ACCOUNT_SID: "acct_9173",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
    EL_BRIDGE_START_DEADLINE_MS: String(EL_FRIST_MS),
    FRISTEN_TAKT_MS: String(TAKT_MS),
    AUFLEGEN_ERNEUT_MS: String(ERNEUT_MS),
  };
  const seed = seedState({
    tenants: [{ id: BETREIBER, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }],
    calls: [OHNE_ZUSTAND, MS_GENAU, OHNE_ZUSTAND_GESTOERT, EINGEHEND_TEXML],
  });
  umgebung.srv = await starteHermesAufPglite({ env, seed });
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
  await umgebung.modell?.close();
});

const ENDE_SQL = `SELECT c.status, c.failure_reason, c.answered_at, c.ended_at, c.bridged_at, c.el_call_control_id,
    (SELECT COALESCE(sum(quantity), 0)::int FROM usage_event u WHERE u.call_id = c.id AND u.kind = 'voice_minute') AS minuten
  FROM call c WHERE c.id = $1`;

const alsMs = (wert) => (wert ? new Date(wert).getTime() : null);
const iso = (ms) => new Date(ms).toISOString();

async function anrufende(callId) {
  const {
    rows: [zeile],
  } = await umgebung.srv.sql(ENDE_SQL, [callId]);
  return {
    status: zeile.status,
    grund: zeile.failure_reason,
    abgehoben: alsMs(zeile.answered_at),
    ende: alsMs(zeile.ended_at),
    verbunden: zeile.bridged_at !== null,
    elLeitung: zeile.el_call_control_id,
    minuten: zeile.minuten,
  };
}

async function datenbankJetzt() {
  const {
    rows: [zeile],
  } = await umgebung.srv.sql("SELECT now() AS jetzt");
  return alsMs(zeile.jetzt);
}

async function warteHoechstens(ms, bedingung) {
  const signal = AbortSignal.timeout(ms);
  await umgebung.srv.warteBis({ signal }, bedingung, [umgebung.attrappe.ereignisse]).catch((fehler) => {
    if (!signal.aborted) throw fehler;
  });
}

function verstrichen(ms) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((weiter) => signal.addEventListener("abort", weiter, { once: true }));
}

async function nichtMehrAktiv(callId, ms = ENDE_SPAETESTENS_MS) {
  await warteHoechstens(ms, async () => (await anrufende(callId)).status !== "active");
  return anrufende(callId);
}

let zaehler = 0;

function signiert(pfad, roh, typ) {
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": typ, "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

function sende(callId, ereignis, leitung = calleeVon(callId)) {
  const vorspannVollstaendigAbgespielt = ereignis === "call.playback.ended" ? { status: "completed" } : {};
  const roh = JSON.stringify({ data: { id: `evt-9173-${(zaehler += 1)}`, event_type: ereignis, payload: { call_control_id: leitung, hangup_cause: "normal_clearing", ...vorspannVollstaendigAbgespielt } } });
  return signiert(`/voice/vorspann?callId=${callId}`, roh, "application/json");
}

function meldeStatus(call, callStatus) {
  const rumpf = new URLSearchParams({ CallSid: call.twilioSid, CallStatus: callStatus }).toString();
  return signiert(`/voice/status?callId=${call.id}`, rumpf, "application/x-www-form-urlencoded");
}

async function anrufStarten() {
  await umgebung.srv.sql("DELETE FROM leitungsplatz");
  zaehler += 1;
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: `+4915112392${String(zaehler).padStart(3, "0")}`, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
  });
  assert.equal(antwort.status, HTTP_OK, "der Anruf startet");
  return (await antwort.json()).callId;
}

async function verbundenerVorspannAnruf(t) {
  const callId = await anrufStarten();
  telnyx.antworten.set(elVon(callId), () => ANGENOMMEN);
  telnyx.antworten.set(calleeVon(callId), () => ANGENOMMEN);
  assert.equal((await sende(callId, "call.answered")).status, HTTP_OK);
  await umgebung.srv.warteBis(t, async () => (await anrufende(callId)).elLeitung === elVon(callId), [umgebung.attrappe.ereignisse]);
  assert.equal((await sende(callId, "call.answered", elVon(callId))).status, HTTP_OK);
  assert.equal((await sende(callId, "call.playback.ended")).status, HTTP_OK);
  await umgebung.srv.warteBis(t, async () => (await anrufende(callId)).verbunden, [umgebung.attrappe.ereignisse]);
  return callId;
}

const ENDE_SCHREIBEN = Object.freeze({ name: "ende_scheitert", tabelle: "call", ereignis: "UPDATE OF status", bedingung: (callId) => `OLD.status = 'active' AND NEW.status <> 'active' AND NEW.id = '${callId}'` });

const ZUSTAND_ENTNEHMEN = Object.freeze({ name: "zustand_entnehmen_scheitert", tabelle: "vorspann_zustand", ereignis: "DELETE", bedingung: (callId) => `OLD.call_id = '${callId}'` });
const IMMER = "> 0";
const EINMAL = "= 1";

async function scheitertEinmal(stelle, callId, kennung) {
  return scheitertImmer({ ...stelle, wie: EINMAL }, callId, kennung);
}

async function scheitertImmer(stelle, callId, kennung) {
  const wie = stelle.wie ?? IMMER;
  const name = `${stelle.name}_${kennung}`;
  await umgebung.srv.sql(`CREATE SEQUENCE ${name}_zaehler`);
  await umgebung.srv.sql(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
  IF nextval('${name}_zaehler') ${wie} THEN RAISE EXCEPTION 'Datenbank scheitert (${name})'; END IF;
  RETURN COALESCE(NEW, OLD); END $$`);
  await umgebung.srv.sql(`CREATE TRIGGER ${name} BEFORE ${stelle.ereignis} ON ${stelle.tabelle} FOR EACH ROW
    WHEN (${stelle.bedingung(callId)}) EXECUTE FUNCTION ${name}()`);
  return { name, tabelle: stelle.tabelle };
}

async function fehlschlaege({ name }) {
  const {
    rows: [zeile],
  } = await umgebung.srv.sql(`SELECT CASE WHEN is_called THEN last_value ELSE 0 END::int AS anzahl FROM ${name}_zaehler`);
  return zeile.anzahl;
}

async function scheitertNichtMehr({ name, tabelle }) {
  await umgebung.srv.sql(`DROP TRIGGER ${name} ON ${tabelle}`);
}

const VERMERK_SQL = `INSERT INTO leitung_auflegen (leitung, weg, provider, call_id, tenant_id, faellig_um, lease_bis, versuche)
  VALUES ($1, $2, 'telnyx', $3, $4, now() + $5::double precision * interval '1 millisecond', NULL, 0) RETURNING gewollt_um`;
const VERMERKE_SQL = "SELECT count(*)::int AS anzahl FROM leitung_auflegen WHERE leitung = $1";

async function vermerke({ leitung, weg, callId, faelligInMs = 0 }) {
  const {
    rows: [zeile],
  } = await umgebung.srv.sql(VERMERK_SQL, [leitung, weg, callId, BETREIBER, faelligInMs]);
  return alsMs(zeile.gewollt_um);
}

async function vermerkeFuer(leitung) {
  const {
    rows: [zeile],
  } = await umgebung.srv.sql(VERMERKE_SQL, [leitung]);
  return zeile.anzahl;
}

const WUNSCH_MIT_MS_SQL = `INSERT INTO leitung_auflegen (leitung, weg, provider, call_id, tenant_id, faellig_um, lease_bis, versuche, gewollt_um)
  VALUES ($1, 'callControl', 'telnyx', $2, $3, now(), NULL, 0, date_trunc('second', now()) - interval '2 seconds' + interval '537 milliseconds') RETURNING gewollt_um`;

test("9173 K1: scheitert nach call.hangup eines verbundenen Vorspann-Anrufs das Schreiben des Endes einige Sekunden lang, bekommt Telnyx 503, und der Anruf endet danach mit dem Moment des ersten call.hangup als Ende, nicht mit dem Ende der Stoerung", GRENZE, async (t) => {
  const callId = await verbundenerVorspannAnruf(t);
  const ausloeser = await scheitertImmer(ENDE_SCHREIBEN, callId, "k1");

  const aufgelegt = await datenbankJetzt();
  assert.equal((await sende(callId, "call.hangup")).status, HTTP_NICHT_ERREICHBAR, "solange das Ende nicht gespeichert ist, bekommt Telnyx auf call.hangup 503");
  assert.ok((await fehlschlaege(ausloeser)) >= 1, "Vorbedingung: Hermes hat versucht, das Ende zu schreiben, und ist gescheitert");
  await verstrichen(STOERUNG_MS);
  assert.equal((await sende(callId, "call.hangup")).status, HTTP_NICHT_ERREICHBAR, "auch die erneute Zustellung waehrend der Stoerung bekommt 503");
  assert.equal((await anrufende(callId)).status, "active", "Vorbedingung: waehrend der Stoerung ist das Ende nicht gespeichert");
  const stoerungVorbei = await datenbankJetzt();
  await scheitertNichtMehr(ausloeser);

  const ende = await nichtMehrAktiv(callId);
  assert.notEqual(ende.status, "active", "nach der Stoerung holt Hermes das Ende nach, statt den Anruf auf active zu lassen");
  assert.ok(
    ende.ende - aufgelegt >= -TOLERANZ_MS && ende.ende - aufgelegt <= ENDE_NACH_AUFGELEGT_HOECHSTENS_MS,
    `ended_at liegt beim ersten call.hangup (${iso(aufgelegt)}), nicht beim Ende der Stoerung (${iso(stoerungVorbei)}); gelesen ${iso(ende.ende)}`,
  );
  assert.equal(ende.minuten, Math.ceil((ende.ende - ende.abgehoben) / MS_JE_MINUTE), "gebucht werden die Minuten von answered_at bis zum call.hangup");
  assert.equal((await sende(callId, "call.hangup")).status, HTTP_OK, "ist das Ende gespeichert, bekommt die naechste Zustellung 200");
  assert.deepEqual(await anrufende(callId), ende, "sie aendert am Ende nichts mehr");
});

test("9173 K3: bestaetigt Telnyx das Ende der Leitung eines Anrufs ohne Vorspann-Zustand, und scheitert das Schreiben des Endes bis zu einem Neustart, endet der Anruf nach dem Neustart failed/zustand_fehlt mit dem Auflegewunsch als Ende", GRENZE, async (t) => {
  const leitung = OHNE_ZUSTAND.callControlId;
  telnyx.antworten.set(leitung, () => SCHON_BEENDET);
  telnyx.antworten.set(OHNE_ZUSTAND.elCallControlId, () => ANGENOMMEN);
  const ausloeser = await scheitertImmer(ENDE_SCHREIBEN, OHNE_ZUSTAND.id, "k3");
  const gewollt = await vermerke({ leitung, weg: "callControl", callId: OHNE_ZUSTAND.id });

  await umgebung.srv.warteBis(t, () => befehleFuer(telnyx.auflegen, leitung).length >= 1, [umgebung.attrappe.ereignisse]);
  await warteHoechstens(ENDE_SPAETESTENS_MS, async () => (await fehlschlaege(ausloeser)) >= 1);
  assert.ok((await fehlschlaege(ausloeser)) >= 1, "Vorbedingung: Hermes hat nach der Bestaetigung versucht, das Ende zu schreiben, und ist gescheitert");
  await verstrichen(STILLE_MS);
  assert.equal((await anrufende(OHNE_ZUSTAND.id)).status, "active", "Vorbedingung: vor dem Neustart ist der Anruf noch nicht beendet");

  umgebung.srv = await umgebung.srv.neustart();
  const neustartUm = await datenbankJetzt();
  await scheitertNichtMehr(ausloeser);
  assert.ok(neustartUm - gewollt > TOLERANZ_MS, "Vorbedingung: der Neustart liegt deutlich nach dem Auflegewunsch");

  const ende = await nichtMehrAktiv(OHNE_ZUSTAND.id, NACH_NEUSTART_SPAETESTENS_MS);
  assert.deepEqual(
    { status: ende.status, grund: ende.grund },
    { status: "failed", grund: "zustand_fehlt" },
    "nach dem Neustart weiss Hermes noch vom bestaetigten Leitungsende und beendet den Anruf, statt ihn auf active zu lassen",
  );
  assert.ok(Math.abs(ende.ende - gewollt) <= TOLERANZ_MS, `ended_at ist der Auflegewunsch (${iso(gewollt)}), nicht der Neustart (${iso(neustartUm)}); gelesen ${iso(ende.ende)}`);
});

test("9173 K4: bestaetigt Telnyx das Ende einer Leitung, deren Anruf es nicht mehr gibt, ist der Vermerk weg und Hermes schickt keine weiteren Auflegebefehle", GRENZE, async (t) => {
  const leitung = "cc_9173_ohne_anruf";
  telnyx.antworten.set(leitung, () => SCHON_BEENDET);
  await vermerke({ leitung, weg: "callControl", callId: "call_9173_gibt_es_nicht" });

  await umgebung.srv.warteBis(t, () => befehleFuer(telnyx.auflegen, leitung).length >= 1, [umgebung.attrappe.ereignisse]);
  await warteHoechstens(ENDE_SPAETESTENS_MS, async () => (await vermerkeFuer(leitung)) === 0);
  assert.equal(await vermerkeFuer(leitung), 0, "nach der Bestaetigung von Telnyx ist der Vermerk zum Auflegen erledigt");

  const befehleVorher = befehleFuer(telnyx.auflegen, leitung).length;
  await verstrichen(RUHE_NACH_BESTAETIGUNG_MS);
  assert.equal(befehleFuer(telnyx.auflegen, leitung).length, befehleVorher, "fuer eine bestaetigte Leitung geht kein weiterer Auflegebefehl an Telnyx");
});

test("9173 K5: ein Zwischenstatus in-progress ueber /voice/status laesst den Vermerk zum Auflegen eines eingehenden TeXML-Anrufs stehen, erst ein Endstatus erledigt ihn", GRENZE, async (t) => {
  const sid = EINGEHEND_TEXML.twilioSid;
  await vermerke({ leitung: sid, weg: "texml", callId: EINGEHEND_TEXML.id, faelligInMs: MS_JE_MINUTE });

  assert.equal((await meldeStatus(EINGEHEND_TEXML, "in-progress")).status, HTTP_OK);
  await umgebung.srv.hintergrund.abwarten();
  await verstrichen(STILLE_MS);
  assert.equal(await vermerkeFuer(sid), 1, "in-progress ist kein Ende der Leitung, der Wunsch aufzulegen bleibt bestehen");

  assert.equal((await meldeStatus(EINGEHEND_TEXML, "completed")).status, HTTP_OK);
  await umgebung.srv.warteBis(t, async () => (await vermerkeFuer(sid)) === 0, [umgebung.attrappe.ereignisse]);
  assert.equal(await vermerkeFuer(sid), 0, "completed bestaetigt das Ende der Leitung");
});

test("9173 H2: bestaetigt Telnyx das Ende einer Leitung, endet der Anruf auf die Millisekunde genau mit dem Auflegewunsch als Ende", GRENZE, async (t) => {
  const leitung = MS_GENAU.callControlId;
  telnyx.antworten.set(leitung, () => SCHON_BEENDET);
  telnyx.antworten.set(MS_GENAU.elCallControlId, () => ANGENOMMEN);
  const {
    rows: [zeile],
  } = await umgebung.srv.sql(WUNSCH_MIT_MS_SQL, [leitung, MS_GENAU.id, BETREIBER]);
  const gewollt = alsMs(zeile.gewollt_um);
  assert.notEqual(gewollt % 1_000, 0, "Vorbedingung: der Auflegewunsch hat einen Bruchteil einer Sekunde");

  await umgebung.srv.warteBis(t, async () => (await anrufende(MS_GENAU.id)).status !== "active", [umgebung.attrappe.ereignisse]);
  const ende = await anrufende(MS_GENAU.id);
  assert.equal(iso(ende.ende), iso(gewollt), "ended_at ist der Auflegewunsch mit seinen Millisekunden, nicht auf die Sekunde gerundet");
  assert.equal(ende.minuten, Math.ceil((ende.ende - ende.abgehoben) / MS_JE_MINUTE), "gebucht werden die Minuten von answered_at bis zum Auflegewunsch");
});

const NACH_STOERUNG_SPAETESTENS_MS = 30_000;
const TRANSKRIPT_SQL = "INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1, $2, 'user', 'Donnerstag um zehn passt mir', now()::text)";
const NACH_DEM_ENDE_SQL = `SELECT c.billed_at, c.transcript_closed_at,
    (SELECT count(*)::int FROM transcript_segment s WHERE s.call_id = c.id) AS transkript,
    (SELECT count(*)::int FROM notification n WHERE n.call_id = c.id) AS meldungen
  FROM call c WHERE c.id = $1`;

async function nachDemEnde(callId) {
  const {
    rows: [zeile],
  } = await umgebung.srv.sql(NACH_DEM_ENDE_SQL, [callId]);
  return { abgerechnet: zeile.billed_at !== null, transkript: zeile.transkript, transkriptGeschlossen: zeile.transcript_closed_at !== null, meldungen: zeile.meldungen };
}

test("9173 K6: scheitert nach call.hangup eines verbundenen Vorspann-Anrufs einmal das Entnehmen des Vorspann-Zustands, bekommt Telnyx 503, und der Anruf endet mit der naechsten Zustellung wie ein Anruf ohne Fehler", GRENZE, async (t) => {
  const referenz = await verbundenerVorspannAnruf(t);
  assert.equal((await sende(referenz, "call.hangup")).status, HTTP_OK);
  const referenzEnde = await nichtMehrAktiv(referenz);
  assert.notEqual(referenzEnde.status, "active", "Vorbedingung: ohne Fehler endet der Referenzanruf mit dem call.hangup");

  const callId = await verbundenerVorspannAnruf(t);
  const ausloeser = await scheitertEinmal(ZUSTAND_ENTNEHMEN, callId, "k6");
  const aufgelegt = await datenbankJetzt();
  assert.equal((await sende(callId, "call.hangup")).status, HTTP_NICHT_ERREICHBAR, "Telnyx bekommt auf call.hangup 503 und stellt es deshalb noch einmal zu");
  assert.ok((await fehlschlaege(ausloeser)) >= 1, "Vorbedingung: Hermes hat versucht, den Vorspann-Zustand zu entnehmen, und ist einmal gescheitert");

  assert.equal((await sende(callId, "call.hangup")).status, HTTP_OK, "die erneute Zustellung bekommt 200");
  const ende = await anrufende(callId);
  assert.notEqual(ende.status, "active", "mit der 200 auf die erneute Zustellung ist der Anruf beendet");
  assert.equal(ende.status, referenzEnde.status, "der Anruf endet mit demselben Status wie ein call.hangup ohne Fehler");
  assert.ok(
    ende.ende - aufgelegt >= -TOLERANZ_MS && ende.ende - aufgelegt <= ENDE_NACH_AUFGELEGT_HOECHSTENS_MS,
    `ended_at liegt kurz nach dem call.hangup (${iso(aufgelegt)}); gelesen ${iso(ende.ende)}`,
  );
});

const GESTOERTES_ENDE = [
  {
    fall: "mit Vorspann-Zustand",
    aufbau: async (t) => {
      const callId = await verbundenerVorspannAnruf(t);
      return { callId, calleeLeitung: calleeVon(callId), andereLeitung: elVon(callId) };
    },
  },
  {
    fall: "ohne Vorspann-Zustand und ohne bridgedAt",
    aufbau: async () => {
      telnyx.antworten.set(OHNE_ZUSTAND_GESTOERT.callControlId, () => ANGENOMMEN);
      telnyx.antworten.set(OHNE_ZUSTAND_GESTOERT.elCallControlId, () => ANGENOMMEN);
      return { callId: OHNE_ZUSTAND_GESTOERT.id, calleeLeitung: OHNE_ZUSTAND_GESTOERT.callControlId, andereLeitung: OHNE_ZUSTAND_GESTOERT.elCallControlId };
    },
  },
];

for (const [nummer, { fall, aufbau }] of GESTOERTES_ENDE.entries()) {
  test(`9173 K7 (${fall}): scheitert nach call.hangup das Schreiben des Endes einige Sekunden lang, bekommt der Kunde keine Fehlermeldung zum laufenden Anruf, das Transkript bleibt, und abgerechnet wird erst nach dem gespeicherten Ende`, GRENZE, async (t) => {
    const { callId, calleeLeitung, andereLeitung } = await aufbau(t);
    await umgebung.srv.sql(TRANSKRIPT_SQL, [callId, BETREIBER]);
    const vorher = await nachDemEnde(callId);
    assert.ok(vorher.transkript >= 1, "Vorbedingung: der Anruf hat ein Transkript");
    const ausloeser = await scheitertImmer(ENDE_SCHREIBEN, callId, `k7_${nummer}`);

    assert.equal((await sende(callId, "call.hangup", calleeLeitung)).status, HTTP_NICHT_ERREICHBAR, "Telnyx bekommt auf call.hangup 503");
    assert.ok((await fehlschlaege(ausloeser)) >= 1, "Vorbedingung: Hermes hat versucht, das Ende zu schreiben, und ist gescheitert");
    await verstrichen(STOERUNG_MS);
    assert.equal((await anrufende(callId)).status, "active", "Vorbedingung: waehrend der Stoerung ist das Ende nicht gespeichert");
    assert.ok(befehleFuer(telnyx.auflegen, andereLeitung).length >= 1, "die andere Leitung wird trotz des gescheiterten Endes aufgelegt");
    assert.deepEqual(
      await nachDemEnde(callId),
      { abgerechnet: false, transkript: vorher.transkript, transkriptGeschlossen: false, meldungen: 0 },
      "solange das Ende nicht gespeichert ist, meldet Hermes dem Kunden keinen gescheiterten Anruf, loescht das Transkript nicht und rechnet nicht ab",
    );

    await scheitertNichtMehr(ausloeser);
    assert.equal((await sende(callId, "call.hangup", calleeLeitung)).status, HTTP_OK, "nach der Stoerung bekommt die erneute Zustellung 200");
    assert.notEqual((await anrufende(callId)).status, "active", "mit der 200 ist das Ende gespeichert");
    await warteHoechstens(NACH_STOERUNG_SPAETESTENS_MS, async () => (await nachDemEnde(callId)).abgerechnet);
    assert.equal((await nachDemEnde(callId)).abgerechnet, true, "nach dem gespeicherten Ende ist der Anruf abgerechnet");
  });
}

const NICHT_VERBUNDEN = [
  { fall: "der Angerufene legt nach dem Abheben vor der Verbindung auf", kennung: "abgehoben", aufbau: abgehobenerVorspannAnruf },
  { fall: "niemand hebt ab", kennung: "klingelt", aufbau: klingelnderVorspannAnruf },
];

async function klingelnderVorspannAnruf() {
  const callId = await anrufStarten();
  telnyx.antworten.set(elVon(callId), () => ANGENOMMEN);
  telnyx.antworten.set(calleeVon(callId), () => ANGENOMMEN);
  return callId;
}

async function abgehobenerVorspannAnruf(t) {
  const callId = await klingelnderVorspannAnruf();
  assert.equal((await sende(callId, "call.answered")).status, HTTP_OK);
  await umgebung.srv.warteBis(t, async () => (await anrufende(callId)).elLeitung === elVon(callId), [umgebung.attrappe.ereignisse]);
  return callId;
}

for (const { fall, kennung, aufbau } of NICHT_VERBUNDEN) {
  test(`9173 K8 (${fall}): scheitert nach call.hangup das Schreiben des Endes und stellt Telnyx sofort nach der 503 erneut zu, sieht der Kunde denselben Status und Grund wie ohne Fehler`, GRENZE, async (t) => {
    const referenz = await aufbau(t);
    assert.equal((await sende(referenz, "call.hangup")).status, HTTP_OK);
    const ohneFehler = await nichtMehrAktiv(referenz);
    assert.notEqual(ohneFehler.status, "active", "Vorbedingung: ohne Fehler endet der Referenzanruf mit dem call.hangup");

    const callId = await aufbau(t);
    const ausloeser = await scheitertEinmal(ENDE_SCHREIBEN, callId, `k8_${kennung}`);
    assert.equal((await sende(callId, "call.hangup")).status, HTTP_NICHT_ERREICHBAR);
    assert.equal((await sende(callId, "call.hangup")).status, HTTP_OK, "die erneute Zustellung bekommt 200");
    assert.ok((await fehlschlaege(ausloeser)) >= 1, "Vorbedingung: Hermes hat versucht, das Ende zu schreiben, und ist gescheitert");

    const ende = await anrufende(callId);
    assert.deepEqual(
      { status: ende.status, grund: ende.grund },
      { status: ohneFehler.status, grund: ohneFehler.grund },
      "die erneute Zustellung beendet den Anruf mit dem wirklichen Ausgang, nicht mit einem Ersatzgrund",
    );
  });
}

test("9011 Aufgelegt: beendet Hermes einen abgehobenen, nie verbundenen Anruf nach einer Stoerung selbst, bevor Telnyx erneut zustellt, bekommt der Kunde trotzdem genau eine Meldung ueber den gescheiterten Anruf", GRENZE, async (t) => {
  const callId = await abgehobenerVorspannAnruf(t);
  const ausloeser = await scheitertImmer(ENDE_SCHREIBEN, callId, "9011_meldung");
  assert.equal((await sende(callId, "call.hangup")).status, HTTP_NICHT_ERREICHBAR);
  await scheitertNichtMehr(ausloeser);

  assert.notEqual((await nichtMehrAktiv(callId)).status, "active", "Vorbedingung: Hermes beendet den Anruf ohne erneute Zustellung");
  await warteHoechstens(NACH_STOERUNG_SPAETESTENS_MS, async () => (await nachDemEnde(callId)).meldungen >= 1);
  assert.equal((await nachDemEnde(callId)).meldungen, 1, "der Kunde erfaehrt vom gescheiterten Anruf");

  assert.equal((await sende(callId, "call.hangup")).status, HTTP_OK);
  await umgebung.srv.hintergrund.abwarten();
  const danach = await nachDemEnde(callId);
  assert.deepEqual([danach.meldungen, danach.abgerechnet], [1, true], "die spaete Zustellung meldet nicht noch einmal");
});

const FUER_DEN_KUNDEN_SQL = `SELECT c.status, c.summary,
    (SELECT count(*)::int FROM usage_event u WHERE u.call_id = c.id AND u.kind = 'voice_minute') AS buchungen,
    (SELECT count(*)::int FROM transcript_segment s WHERE s.call_id = c.id) AS zeilen,
    ARRAY(SELECT n.body FROM notification n WHERE n.call_id = c.id ORDER BY n.id) AS meldungen
  FROM call c WHERE c.id = $1`;

async function fuerDenKunden(callId) {
  await umgebung.srv.hintergrund.abwarten();
  const {
    rows: [zeile],
  } = await umgebung.srv.sql(FUER_DEN_KUNDEN_SQL, [callId]);
  const { meldungen, ...rest } = zeile;
  return { ...rest, meldungen: meldungen.map((text) => text.split(": ").at(-1)) };
}

async function verbundenesGespraech(t) {
  const callId = await verbundenerVorspannAnruf(t);
  await umgebung.srv.sql("UPDATE call SET elevenlabs_conversation_id = $2 WHERE id = $1", [callId, gespraechVon(callId)]);
  return callId;
}

async function liefertDasGespraechSpaeter(callId) {
  await verstrichen(STILLE_MS);
  elevenLabs.fertig.add(gespraechVon(callId));
  await warteHoechstens(NACH_STOERUNG_SPAETESTENS_MS, async () => (await nachDemEnde(callId)).meldungen >= 1);
}

test("9011 Aufgelegt: beendet Hermes ein verbundenes Gespraech nach einer Stoerung selbst, bevor Telnyx erneut zustellt und bevor ElevenLabs das Gespraech liefert, bekommt der Kunde genau eine Meldung, und sie fasst das Gespraech zusammen, nicht nur den Eroeffnungssatz", GRENZE, async (t) => {
  const ohneStoerung = await verbundenesGespraech(t);
  assert.equal((await sende(ohneStoerung, "call.hangup")).status, HTTP_OK);
  await liefertDasGespraechSpaeter(ohneStoerung);
  const erwartet = { status: "completed", summary: AUS_DEM_GESPRAECH, buchungen: 1, zeilen: 0, meldungen: [AUS_DEM_GESPRAECH] };
  assert.deepEqual(await fuerDenKunden(ohneStoerung), erwartet, "Vorbedingung: ohne Stoerung beruht die Meldung auf dem Gespraech");

  const callId = await verbundenesGespraech(t);
  const ausloeser = await scheitertImmer(ENDE_SCHREIBEN, callId, "9011_gespraech");
  assert.equal((await sende(callId, "call.hangup")).status, HTTP_NICHT_ERREICHBAR);
  await scheitertNichtMehr(ausloeser);
  assert.notEqual((await nichtMehrAktiv(callId)).status, "active", "Vorbedingung: Hermes beendet den Anruf ohne erneute Zustellung");
  await liefertDasGespraechSpaeter(callId);
  assert.deepEqual(await fuerDenKunden(callId), erwartet, "nach der Stoerung bekommt der Kunde dasselbe wie ohne: eine Meldung ueber das Gespraech, eine Buchung, und keine verspaeteten Gespraechszeilen");

  assert.equal((await sende(callId, "call.hangup")).status, HTTP_OK);
  await verstrichen(2 * ERGEBNIS_ABSTAND_MS + STILLE_MS);
  assert.deepEqual(await fuerDenKunden(callId), erwartet, "die spaete Zustellung aendert nichts mehr");
});

const auflegeBefehle = (leitung) => befehleFuer(telnyx.auflegen, leitung).length;

test("9012: legt der Angerufene auf und lassen sich weder das Ende noch der Auflegewunsch speichern und scheitert der Befehl an die Leitung zu ElevenLabs, legt Hermes sie ohne Ereignis von aussen erneut auf, sobald es das Ende nachgeholt hat", GRENZE, async (t) => {
  const callId = await verbundenerVorspannAnruf(t);
  telnyx.antworten.set(elVon(callId), () => SCHEITERT);
  const ende = await endeSchreibenScheitert(umgebung.srv.sql, callId);
  const wunsch = await auflegewunschSpeichernScheitert(umgebung.srv.sql, elVon(callId));

  assert.equal((await sende(callId, "call.hangup")).status, HTTP_NICHT_ERREICHBAR);
  await umgebung.srv.warteBis(t, () => auflegeBefehle(elVon(callId)) >= 1, [umgebung.attrappe.ereignisse]);
  assert.ok((await ende.versuche()) >= 1, "Vorbedingung: Hermes konnte das Ende nicht speichern");
  assert.ok((await wunsch.versuche()) >= 1, "Vorbedingung: Hermes konnte den Auflegewunsch nicht speichern");
  await verstrichen(STILLE_MS);
  assert.equal((await anrufende(callId)).status, "active", "Vorbedingung: waehrend der Stoerung ist das Ende nicht gespeichert");
  const vorher = auflegeBefehle(elVon(callId));

  await wunsch.beheben();
  await ende.beheben();
  assert.notEqual((await nichtMehrAktiv(callId)).status, "active", "Vorbedingung: Hermes holt das Ende ohne erneute Zustellung nach");
  await warteHoechstens(ENDE_SPAETESTENS_MS, () => auflegeBefehle(elVon(callId)) > vorher);
  telnyx.antworten.set(elVon(callId), () => SCHON_BEENDET);
  assert.ok(auflegeBefehle(elVon(callId)) > vorher, `nach dem nachgeholten Ende bekommt die noch offene Leitung zu ElevenLabs erneut einen Auflegebefehl; vorher ${vorher}, danach ${auflegeBefehle(elVon(callId))}`);
  assert.equal(auflegeBefehle(calleeVon(callId)), 0, "die Leitung des Angerufenen ist schon beendet und bekommt keinen Befehl");
});

const WER_LEGT_AUF = [
  { wer: "der Angerufene", gemeldet: calleeVon, andere: elVon },
  { wer: "ElevenLabs", gemeldet: elVon, andere: calleeVon },
];

for (const { wer, gemeldet, andere } of WER_LEGT_AUF) {
  test(`9012: legt ${wer} ein verbundenes Gespraech auf, bekommt nur die andere Leitung einen Auflegebefehl, und zwar genau einen`, GRENZE, async (t) => {
    const callId = await verbundenerVorspannAnruf(t);
    telnyx.antworten.set(andere(callId), () => SCHON_BEENDET);
    assert.equal((await sende(callId, "call.hangup", gemeldet(callId))).status, HTTP_OK);
    assert.notEqual((await nichtMehrAktiv(callId)).status, "active");
    await umgebung.srv.warteBis(t, () => auflegeBefehle(andere(callId)) >= 1, [umgebung.attrappe.ereignisse]);

    await verstrichen(ERNEUT_MS + STILLE_MS);
    assert.deepEqual(
      { gemeldet: auflegeBefehle(gemeldet(callId)), andere: auflegeBefehle(andere(callId)) },
      { gemeldet: 0, andere: 1 },
      "die Leitung, deren Ende Telnyx gemeldet hat, wird nicht noch einmal aufgelegt, die andere genau einmal",
    );
  });
}
