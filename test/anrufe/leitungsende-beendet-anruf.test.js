import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv, isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ELEVENLABS_AUFLEGEN_SCHLUESSEL, TELNYX_AUFLEGEN_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteAttrappe } from "./attrappen-server.js";

const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;
const HTTP_NICHT_VERARBEITBAR = 422;
const AUDIO_BYTES = 200_000;
const MS_JE_MINUTE = 60_000;
const WAHL_PFAD = "/v2/calls";
const TEXML_ANRUF = "/Calls/";
const TAKT_MS = 50;
const ERNEUT_MS = 3_000;
const EL_FRIST_MS = 1_500;
const TOLERANZ_MS = 1_000;
const STILLE_MS = 2 * TAKT_MS + 1_000;
const ENDE_SPAETESTENS_MS = 4 * ERNEUT_MS + 5_000;
const NACH_NEUSTART_SPAETESTENS_MS = 70_000;
const LANGE_HOECHSTDAUER_S = 1_800;
const LAEUFT_SEIT_S = 90;

const SCHON_BEENDET = Object.freeze({ status: HTTP_NICHT_VERARBEITBAR, code: "90018" });
const UNBEKANNT = Object.freeze({ status: HTTP_NICHT_VERARBEITBAR, code: "90015" });
const ANGENOMMEN = Object.freeze({ status: HTTP_OK });
const TEXML_UNBEKANNT = Object.freeze({ status: HTTP_NICHT_GEFUNDEN });

const BETREIBER = seedCall().tenantId;

const VERBUNDEN = seedCall({
  id: "call_9011_h2_verbunden",
  provider: "telnyx",
  costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  status: "active",
  callControlId: "cc_9011_h2_verbunden",
  elCallControlId: "cc_9011_h2_verbunden_el",
  startedAt: isoVor(LAEUFT_SEIT_S),
  answeredAt: isoVor(LAEUFT_SEIT_S),
  maxDurationS: LANGE_HOECHSTDAUER_S,
});

const eingehendTexml = (name) =>
  seedCall({
    id: `call_9011_h2_${name}`,
    provider: "telnyx",
    direction: "inbound",
    status: "active",
    twilioSid: `CA_9011_h2_${name}`,
    startedAt: isoVor(LAEUFT_SEIT_S),
    answeredAt: isoVor(LAEUFT_SEIT_S),
    maxDurationS: LANGE_HOECHSTDAUER_S,
  });

const TEXML_MIT_VERMERK = eingehendTexml("texml_vermerk");
const TEXML_REFERENZ = eingehendTexml("texml_referenz");

const umgebung = {};
const telnyx = { auflegen: [], texml: [], antworten: new Map(), texmlAntworten: new Map() };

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
  const naechste = telnyx.texmlAntworten.get(leitung)?.(befehleFuer(telnyx.texml, leitung).length) ?? ANGENOMMEN;
  if (naechste.status === HTTP_OK) return json(antwort, HTTP_OK, { sid: leitung, status: "completed" });
  return json(antwort, naechste.status, { errors: [{ title: "Resource not found" }] });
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
  if (anfrage.url === WAHL_PFAD) return beantworteWahl(antwort, rumpf);
  if (anfrage.url.endsWith("/actions/hangup")) return beantworteAuflegen(antwort, anfrage.url);
  const texml = anfrage.url.includes(TEXML_ANRUF);
  if (texml && anfrage.method === "GET") return json(antwort, HTTP_OK, { status: "in-progress" });
  if (texml) return beantworteTexml(antwort, anfrage.url);
  return json(antwort, HTTP_OK, { data: { result: "ok" } });
}

before(async () => {
  umgebung.attrappe = await starteAttrappe(beantworte);
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv("agent_9011_h2"),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_9011_h2",
    ELEVENLABS_API_KEY: ELEVENLABS_AUFLEGEN_SCHLUESSEL,
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_9011_h2",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: TELNYX_AUFLEGEN_SCHLUESSEL,
    TELNYX_CONNECTION_ID: "conn_9011_h2",
    TELNYX_ACCOUNT_SID: "acct_9011_h2",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
    EL_BRIDGE_START_DEADLINE_MS: String(EL_FRIST_MS),
    FRISTEN_TAKT_MS: String(TAKT_MS),
    AUFLEGEN_ERNEUT_MS: String(ERNEUT_MS),
  };
  const seed = seedState({
    tenants: [{ id: BETREIBER, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }],
    calls: [VERBUNDEN, TEXML_MIT_VERMERK, TEXML_REFERENZ],
  });
  umgebung.srv = await starteHermesAufTestdatenbank({ env, seed });
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

const ENDE_SQL = `SELECT c.status, c.failure_reason, c.answered_at, c.ended_at,
    (SELECT COALESCE(sum(quantity), 0)::int FROM usage_event u WHERE u.call_id = c.id AND u.kind = 'voice_minute') AS minuten
  FROM call c WHERE c.id = $1`;

const alsMs = (wert) => (wert ? new Date(wert).getTime() : null);

async function anrufende(callId) {
  const {
    rows: [zeile],
  } = await umgebung.srv.sql(ENDE_SQL, [callId]);
  return { status: zeile.status, grund: zeile.failure_reason, abgehoben: alsMs(zeile.answered_at), ende: alsMs(zeile.ended_at), minuten: zeile.minuten };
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
  const roh = JSON.stringify({ data: { id: `evt-9011-h2-${(zaehler += 1)}`, event_type: ereignis, payload: { call_control_id: leitung, hangup_cause: "normal_clearing", ...vorspannVollstaendigAbgespielt } } });
  return signiert(`/voice/vorspann?callId=${callId}`, roh, "application/json");
}

function meldeEndstatus(call) {
  const rumpf = new URLSearchParams({ CallSid: call.twilioSid, CallStatus: "completed" }).toString();
  return signiert(`/voice/status?callId=${call.id}`, rumpf, "application/x-www-form-urlencoded");
}

async function anrufStarten() {
  await umgebung.srv.sql("DELETE FROM leitungsplatz");
  zaehler += 1;
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: `+4915112391${String(zaehler).padStart(3, "0")}`, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
  });
  assert.equal(antwort.status, HTTP_OK, "der Anruf startet");
  return (await antwort.json()).callId;
}

async function elFristOhneAufgelegtMeldung(t, antwortAuf) {
  const callId = await anrufStarten();
  const leitungen = [calleeVon(callId), elVon(callId)];
  for (const leitung of leitungen) telnyx.antworten.set(leitung, antwortAuf);
  assert.equal((await sende(callId, "call.answered")).status, HTTP_OK);
  await umgebung.srv.warteBis(t, async () => (await anrufende(callId)).abgehoben !== null, [umgebung.attrappe.ereignisse]);
  assert.equal((await sende(callId, "call.playback.ended")).status, HTTP_OK);
  await umgebung.srv.warteBis(t, () => leitungen.every((leitung) => befehleFuer(telnyx.auflegen, leitung).length >= 1), [umgebung.attrappe.ereignisse]);
  const ersterWunsch = await datenbankJetzt();
  return { callId, leitungen, ersterWunsch };
}

async function zweiterBefehlUm(leitungen) {
  await warteHoechstens(ENDE_SPAETESTENS_MS, () => leitungen.some((leitung) => befehleFuer(telnyx.auflegen, leitung).length >= 2));
  return datenbankJetzt();
}

function endetWieBeiAufgelegt(ende, { ersterWunsch, bestaetigt }) {
  assert.equal(ende.status, "failed", "Telnyx hat das Ende beider Leitungen bestaetigt; der Anruf endet wie bei call.hangup nach der EL-Frist, statt auf active zu bleiben");
  assert.equal(ende.grund, "el_frist", "der Grund ist derselbe wie bei call.hangup in diesem Zustand");
  assert.ok(
    Math.abs(ende.ende - ersterWunsch) <= TOLERANZ_MS,
    `ended_at ist der Moment des ersten Auflegewunsches (${new Date(ersterWunsch).toISOString()}), nicht der der Bestaetigung (${new Date(bestaetigt).toISOString()}); gelesen ${new Date(ende.ende).toISOString()}`,
  );
  assert.equal(ende.minuten, Math.ceil((ende.ende - ende.abgehoben) / MS_JE_MINUTE), "gebucht werden die Minuten von answered_at bis zum gewollten Ende");
  assert.ok(ende.minuten >= 1, "ein abgehobener Anruf bucht mindestens eine Minute");
}

const zuerstAngenommenDann = (bestaetigung) => (n) => (n === 1 ? ANGENOMMEN : bestaetigung);

test("9011 H2 K1: nimmt Telnyx das erste Auflegen nach der EL-Frist an und meldet beim zweiten 90018, ohne dass je call.hangup kommt, endet der Anruf failed/el_frist mit dem ersten Auflegewunsch als Ende", GRENZE, async (t) => {
  const szenario = await elFristOhneAufgelegtMeldung(t, zuerstAngenommenDann(SCHON_BEENDET));
  const bestaetigt = await zweiterBefehlUm(szenario.leitungen);
  const ende = await nichtMehrAktiv(szenario.callId);

  assert.ok(bestaetigt - szenario.ersterWunsch >= ERNEUT_MS - TOLERANZ_MS, "Vorbedingung: die Bestaetigung 90018 kommt erst mit der Wiederholung, deutlich nach dem ersten Wunsch");
  endetWieBeiAufgelegt(ende, { ersterWunsch: szenario.ersterWunsch, bestaetigt });
});

test("9011 H2 K2: meldet Telnyx beim zweiten Auflegen 90015 (Leitung unbekannt), endet der Anruf ebenso wie bei call.hangup", GRENZE, async (t) => {
  const szenario = await elFristOhneAufgelegtMeldung(t, zuerstAngenommenDann(UNBEKANNT));
  const bestaetigt = await zweiterBefehlUm(szenario.leitungen);
  const ende = await nichtMehrAktiv(szenario.callId);

  endetWieBeiAufgelegt(ende, { ersterWunsch: szenario.ersterWunsch, bestaetigt });
});

test("9011 H2 K4: kommt nach diesem Ende doch noch call.hangup fuer beide Leitungen, aendern sich Status, Grund, Ende und Minuten nicht", GRENZE, async (t) => {
  const szenario = await elFristOhneAufgelegtMeldung(t, zuerstAngenommenDann(SCHON_BEENDET));
  const ende = await nichtMehrAktiv(szenario.callId);
  assert.notEqual(ende.status, "active", "Vorbedingung: der Anruf ist nach der Bestaetigung von Telnyx beendet");

  for (const leitung of szenario.leitungen) assert.equal((await sende(szenario.callId, "call.hangup", leitung)).status, HTTP_OK);
  await umgebung.srv.hintergrund.abwarten();
  await verstrichen(STILLE_MS);

  assert.deepEqual(await anrufende(szenario.callId), ende, "ein spaetes call.hangup aendert am Ende nichts mehr");
});

test("9011 H2 K5: ein verbundenes Gespraech mit Restminuten und ohne Vermerk bleibt active, auch wenn daneben ein anderer Anruf ueber die Bestaetigung seiner Leitung endet", GRENZE, async (t) => {
  const szenario = await elFristOhneAufgelegtMeldung(t, zuerstAngenommenDann(SCHON_BEENDET));
  const ende = await nichtMehrAktiv(szenario.callId);
  assert.notEqual(ende.status, "active", "Vorbedingung: der andere Anruf ist ueber die Bestaetigung seiner Leitung beendet");
  await verstrichen(STILLE_MS);

  assert.equal((await anrufende(VERBUNDEN.id)).status, "active", "das verbundene Gespraech laeuft weiter");
  assert.deepEqual(
    [befehleFuer(telnyx.auflegen, VERBUNDEN.callControlId).length, befehleFuer(telnyx.auflegen, VERBUNDEN.elCallControlId).length],
    [0, 0],
    "fuer die Leitungen des verbundenen Gespraechs geht kein Auflegebefehl hinaus",
  );
});

const TEXML_VERMERK_SQL = `INSERT INTO leitung_auflegen (leitung, weg, provider, call_id, tenant_id, faellig_um, lease_bis, versuche)
  VALUES ($1, 'texml', 'telnyx', $2, $3, now(), NULL, 0) RETURNING faellig_um`;

test("9011 H2 K6: hat ein laufender eingehender TeXML-Anruf einen Vermerk zum Auflegen und meldet Telnyx auf das zweite endCall 404, endet er wie bei /voice/status, mit dem Wunsch als Ende", GRENZE, async (t) => {
  assert.equal((await meldeEndstatus(TEXML_REFERENZ)).status, HTTP_OK);
  await umgebung.srv.warteBis(t, async () => (await anrufende(TEXML_REFERENZ.id)).status !== "active", [umgebung.attrappe.ereignisse]);
  const referenz = await anrufende(TEXML_REFERENZ.id);

  const sid = TEXML_MIT_VERMERK.twilioSid;
  telnyx.texmlAntworten.set(sid, zuerstAngenommenDann(TEXML_UNBEKANNT));
  const {
    rows: [vermerk],
  } = await umgebung.srv.sql(TEXML_VERMERK_SQL, [sid, TEXML_MIT_VERMERK.id, BETREIBER]);
  const gewollt = alsMs(vermerk.faellig_um);
  await umgebung.srv.warteBis(t, () => befehleFuer(telnyx.texml, sid).length >= 1, [umgebung.attrappe.ereignisse]);
  await warteHoechstens(ENDE_SPAETESTENS_MS, () => befehleFuer(telnyx.texml, sid).length >= 2);
  const bestaetigt = await datenbankJetzt();

  const ende = await nichtMehrAktiv(TEXML_MIT_VERMERK.id);
  assert.deepEqual(
    { status: ende.status, grund: ende.grund },
    { status: referenz.status, grund: referenz.grund },
    "nach 404 auf endCall endet der Anruf mit Status und Grund wie bei einem Endstatus ueber /voice/status, statt auf active zu bleiben",
  );
  assert.ok(
    Math.abs(ende.ende - gewollt) <= TOLERANZ_MS,
    `ended_at ist der Moment des Wunsches (${new Date(gewollt).toISOString()}), nicht der der 404-Antwort (${new Date(bestaetigt).toISOString()}); gelesen ${new Date(ende.ende).toISOString()}`,
  );
  assert.equal(ende.minuten, Math.ceil((ende.ende - ende.abgehoben) / MS_JE_MINUTE), "gebucht werden die Minuten von answered_at bis zum gewollten Ende");
  assert.equal(referenz.minuten, Math.ceil((referenz.ende - referenz.abgehoben) / MS_JE_MINUTE), "Vergleich: so bucht auch /voice/status");
});

const NACH_FEHLER_SPAETESTENS_MS = 8 * ERNEUT_MS + 5_000;
const ENDE_SCHREIBEN = Object.freeze({ name: "ende_scheitert", tabelle: "call", ereignis: "UPDATE OF status", bedingung: (callId) => `OLD.status = 'active' AND NEW.status <> 'active' AND NEW.id = '${callId}'` });
const ZUSTAND_ENTNEHMEN = Object.freeze({ name: "zustand_entnehmen_scheitert", tabelle: "vorspann_zustand", ereignis: "DELETE", bedingung: (callId) => `OLD.call_id = '${callId}'` });
const EINMAL = "einmal";
const IMMER = "immer";

function scheiternSql({ name }, wie) {
  const ausloesen = wie === EINMAL ? `nextval('${name}_zaehler') = 1` : `nextval('${name}_zaehler') > 0`;
  return `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
  IF ${ausloesen} THEN RAISE EXCEPTION 'Datenbank scheitert (${name})'; END IF;
  RETURN COALESCE(NEW, OLD); END $$`;
}

async function fehlschlaege({ name }) {
  const {
    rows: [zeile],
  } = await umgebung.srv.sql(`SELECT CASE WHEN is_called THEN last_value ELSE 0 END::int AS anzahl FROM ${name}_zaehler`);
  return zeile.anzahl;
}

async function scheitert(stelle, callId, wie) {
  const ausloeser = { name: `${stelle.name}_${wie}`, tabelle: stelle.tabelle };
  await umgebung.srv.sql(`CREATE SEQUENCE ${ausloeser.name}_zaehler`);
  await umgebung.srv.sql(scheiternSql(ausloeser, wie));
  await umgebung.srv.sql(`CREATE TRIGGER ${ausloeser.name} BEFORE ${stelle.ereignis} ON ${stelle.tabelle} FOR EACH ROW
    WHEN (${stelle.bedingung(callId)}) EXECUTE FUNCTION ${ausloeser.name}()`);
  return ausloeser;
}

async function scheitertNichtMehr({ name, tabelle }) {
  await umgebung.srv.sql(`DROP TRIGGER ${name} ON ${tabelle}`);
}

async function nurDieCalleeLeitungWirdBestaetigt(t, callId) {
  telnyx.antworten.set(calleeVon(callId), zuerstAngenommenDann(SCHON_BEENDET));
  telnyx.antworten.set(elVon(callId), () => ANGENOMMEN);
  assert.equal((await sende(callId, "call.answered")).status, HTTP_OK);
  await umgebung.srv.warteBis(t, async () => (await anrufende(callId)).abgehoben !== null, [umgebung.attrappe.ereignisse]);
  assert.equal((await sende(callId, "call.playback.ended")).status, HTTP_OK);
  const leitungen = [calleeVon(callId), elVon(callId)];
  await umgebung.srv.warteBis(t, () => leitungen.every((leitung) => befehleFuer(telnyx.auflegen, leitung).length >= 1), [umgebung.attrappe.ereignisse]);
  return datenbankJetzt();
}

test("9011 H2 K1b: scheitert das Schreiben des Endes nach der Bestaetigung 90018 einmal, versucht Hermes es erneut und der Anruf endet failed/el_frist mit dem ersten Auflegewunsch als Ende, statt auf active zu bleiben", GRENZE, async (t) => {
  const callId = await anrufStarten();
  const ausloeser = await scheitert(ENDE_SCHREIBEN, callId, EINMAL);
  const ersterWunsch = await nurDieCalleeLeitungWirdBestaetigt(t, callId);
  const bestaetigt = await zweiterBefehlUm([calleeVon(callId)]);
  await warteHoechstens(ENDE_SPAETESTENS_MS, async () => (await fehlschlaege(ausloeser)) >= 1);
  assert.ok((await fehlschlaege(ausloeser)) >= 1, "Vorbedingung: Hermes hat nach der Bestaetigung versucht, das Ende zu schreiben, und ist einmal gescheitert");

  const ende = await nichtMehrAktiv(callId, NACH_FEHLER_SPAETESTENS_MS);
  endetWieBeiAufgelegt(ende, { ersterWunsch, bestaetigt });
});

test("9011 H2 K1d: scheitert nach der Bestaetigung 90018 einmal ein Schritt vor dem Schreiben des Endes (der Vorspann-Zustand laesst sich nicht entnehmen), versucht Hermes es erneut und der Anruf endet failed/el_frist mit dem ersten Auflegewunsch als Ende, statt auf active zu bleiben", GRENZE, async (t) => {
  const callId = await anrufStarten();
  const ersterWunsch = await nurDieCalleeLeitungWirdBestaetigt(t, callId);
  const ausloeser = await scheitert(ZUSTAND_ENTNEHMEN, callId, EINMAL);
  const bestaetigt = await zweiterBefehlUm([calleeVon(callId)]);
  await warteHoechstens(ENDE_SPAETESTENS_MS, async () => (await fehlschlaege(ausloeser)) >= 1);
  assert.ok((await fehlschlaege(ausloeser)) >= 1, "Vorbedingung: Hermes hat nach der Bestaetigung versucht, den Vorspann-Zustand zu entnehmen, und ist einmal gescheitert");

  const ende = await nichtMehrAktiv(callId, NACH_FEHLER_SPAETESTENS_MS);
  endetWieBeiAufgelegt(ende, { ersterWunsch, bestaetigt });
});

test("9011 H2 K3: startet Hermes zwischen dem angenommenen ersten und dem bestaetigten Auflegen neu, endet der Anruf genauso, mit dem ersten Wunsch vor dem Neustart als Ende", GRENZE, async (t) => {
  const zustand = { neugestartet: false };
  const szenario = await elFristOhneAufgelegtMeldung(t, () => (zustand.neugestartet ? SCHON_BEENDET : ANGENOMMEN));
  assert.equal((await anrufende(szenario.callId)).status, "active", "Vorbedingung: vor dem Neustart ist der Anruf noch nicht beendet");

  await verstrichen(TOLERANZ_MS);
  umgebung.srv = await umgebung.srv.neustart();
  const neustartUm = await datenbankJetzt();
  zustand.neugestartet = true;

  const ende = await nichtMehrAktiv(szenario.callId, NACH_NEUSTART_SPAETESTENS_MS);
  assert.ok(neustartUm - szenario.ersterWunsch > TOLERANZ_MS, "Vorbedingung: der Neustart liegt deutlich nach dem ersten Wunsch");
  endetWieBeiAufgelegt(ende, { ersterWunsch: szenario.ersterWunsch, bestaetigt: neustartUm });
});

const VERMERK_DA_SQL = "SELECT count(*)::int AS anzahl FROM leitung_auflegen WHERE leitung = $1";

test("9011 H2 K1c: scheitert das Schreiben des Endes nach der Bestaetigung 90018 bis zu einem Neustart von Hermes, endet der Anruf nach dem Neustart failed/el_frist mit dem ersten Auflegewunsch vor dem Neustart als Ende, statt auf active zu bleiben", GRENZE, async (t) => {
  const callId = await anrufStarten();
  const ausloeser = await scheitert(ENDE_SCHREIBEN, callId, IMMER);
  const ersterWunsch = await nurDieCalleeLeitungWirdBestaetigt(t, callId);
  const bestaetigt = await zweiterBefehlUm([calleeVon(callId)]);
  await warteHoechstens(ENDE_SPAETESTENS_MS, async () => (await fehlschlaege(ausloeser)) >= 1);
  assert.ok((await fehlschlaege(ausloeser)) >= 1, "Vorbedingung: Hermes hat nach der Bestaetigung versucht, das Ende zu schreiben, und ist gescheitert");
  await verstrichen(STILLE_MS);
  assert.equal((await anrufende(callId)).status, "active", "Vorbedingung: vor dem Neustart ist der Anruf noch nicht beendet");
  const {
    rows: [vermerk],
  } = await umgebung.srv.sql(VERMERK_DA_SQL, [calleeVon(callId)]);

  umgebung.srv = await umgebung.srv.neustart();
  await scheitertNichtMehr(ausloeser);

  const ende = await nichtMehrAktiv(callId, NACH_NEUSTART_SPAETESTENS_MS);
  assert.notEqual(ende.status, "active", `nach dem Neustart weiss Hermes noch vom bestaetigten Leitungsende und beendet den Anruf (Vermerke fuer die Leitung vor dem Neustart: ${String(vermerk.anzahl)})`);
  endetWieBeiAufgelegt(ende, { ersterWunsch, bestaetigt });
});
