import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ELEVENLABS_AUFLEGEN_SCHLUESSEL, TELNYX_AUFLEGEN_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { starteAttrappe } from "./attrappen-server.js";
import { WARTEZEIT_VERGEHT_SQL } from "./leitung-nachfrage-attrappe.js";

const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const HTTP_OK = 200;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_SERVER_FEHLER = 500;
const AUDIO_BYTES = 200_000;
const WAHL_PFAD = "/v2/calls";
const TAKT_MS = 40;
const ERNEUT_MS = 300;
const WARTEZEIT_OHNE_TAKTE_MS = 60_000;
const BEGINN = "2026-01-05T10:00:00.000Z";
const ENDE = "2026-01-05T10:01:00.000Z";
const SCHEITERT = Object.freeze({ status: HTTP_SERVER_FEHLER, code: "10007" });
const SCHON_BEENDET = Object.freeze({ status: HTTP_NICHT_VERARBEITBAR, code: "90018" });
const UNBEKANNT = Object.freeze({ status: HTTP_NICHT_VERARBEITBAR, code: "90015" });
const LEITUNG_MELDET_SICH = ["call.initiated", "call.ringing", "call.answered", "call.playback.ended"];

const beendet = (name) =>
  seedCall({
    id: `call_9010_${name}`,
    provider: "telnyx",
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    status: "failed",
    failureReason: "network",
    startedAt: BEGINN,
    endedAt: ENDE,
    billedAt: ENDE,
  });

const NEUSTART = beendet("neustart");
const AUFGELEGT_BESTAETIGT = beendet("aufgelegt_bestaetigt");
const SCHON_WEG = beendet("schon_weg");
const NIE_GEKANNT = beendet("nie_gekannt");
const ANGENOMMEN = beendet("angenommen");
const FUENF_VERSUCHE = beendet("fuenf_versuche");
const TAKT_SCHEITERT = beendet("takt_scheitert");
const MANDANT = { id: seedCall().tenantId, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME };

const umgebung = {};
const telnyx = { auflegen: [], antworten: new Map(), wiedergabeScheitert: false };

const leseRumpf = async (anfrage) => {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  return Buffer.concat(teile).toString();
};

const json = (antwort, status, rumpf) => {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(JSON.stringify(rumpf));
};

const leitungAus = (pfad) => decodeURIComponent(pfad.split("/")[3]);

function beantworteAuflegen(antwort, pfad) {
  const leitung = leitungAus(pfad);
  telnyx.auflegen.push(leitung);
  const folge = telnyx.antworten.get(leitung) ?? [];
  const naechste = folge.length > 1 ? folge.shift() : folge[0];
  if (!naechste) return json(antwort, HTTP_OK, { data: { result: "ok" } });
  return json(antwort, naechste.status, { errors: [{ code: naechste.code, title: "Fehler" }] });
}

async function beantworte(anfrage, antwort) {
  const rumpf = await leseRumpf(anfrage);
  if (anfrage.url.startsWith("/v1/text-to-speech/")) {
    antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return antwort.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  if (anfrage.url === WAHL_PFAD) return json(antwort, HTTP_OK, { data: { call_control_id: `cc_${JSON.parse(rumpf).command_id}` } });
  if (anfrage.url.endsWith("/actions/hangup")) return beantworteAuflegen(antwort, anfrage.url);
  if (anfrage.url.endsWith("/actions/playback_start") && telnyx.wiedergabeScheitert) return json(antwort, HTTP_SERVER_FEHLER, { errors: [{ code: "10007", title: "Fehler" }] });
  return json(antwort, HTTP_OK, { data: { result: "ok" } });
}

before(async () => {
  umgebung.attrappe = await starteAttrappe(beantworte);
  umgebung.signer = makeTelnyxSigner();
  umgebung.env = {
    ...elInboundInitSpawnEnv("agent_9010"),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_9010",
    ELEVENLABS_API_KEY: ELEVENLABS_AUFLEGEN_SCHLUESSEL,
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_9010",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: TELNYX_AUFLEGEN_SCHLUESSEL,
    TELNYX_CONNECTION_ID: "conn_9010",
    TELNYX_ACCOUNT_SID: "acct_9010",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
    FRISTEN_TAKT_MS: String(TAKT_MS),
    AUFLEGEN_ERNEUT_MS: String(ERNEUT_MS),
  };
  const seed = seedState({
    tenants: [MANDANT],
    calls: [NEUSTART, ANGENOMMEN],
  });
  await Promise.all([
    starteHermesAufTestdatenbank({ env: umgebung.env, seed }).then((srv) => {
      umgebung.srv = srv;
    }),
    starteHermesAufTestdatenbank({
      env: { ...umgebung.env, AUFLEGEN_ERNEUT_MS: String(WARTEZEIT_OHNE_TAKTE_MS) },
      seed: seedState({ tenants: [MANDANT], calls: [AUFGELEGT_BESTAETIGT, SCHON_WEG, NIE_GEKANNT, FUENF_VERSUCHE, TAKT_SCHEITERT] }),
    }).then((srv) => {
      umgebung.ohneTakte = srv;
    }),
  ]);
  await umgebung.ohneTakte.hintergrund.anhalten();
}, GRENZE);

after(async () => {
  await Promise.all([umgebung.srv?.stop(), umgebung.ohneTakte?.stop()]);
  await umgebung.attrappe?.close();
});

const auflegeBefehle = (leitung) => telnyx.auflegen.filter((eintrag) => eintrag === leitung).length;
async function befehleBis(t, leitung, anzahl) {
  await warteAuf(
    () => `${anzahl} Auflegebefehle fuer ${leitung}, bisher ${auflegeBefehle(leitung)}`,
    (signal) => umgebung.srv.warteBis({ signal }, () => auflegeBefehle(leitung) >= anzahl, [umgebung.attrappe.ereignisse]),
    t.signal,
  );
  return auflegeBefehle(leitung);
}

let ereignisZaehler = 0;
const neueKennung = () => `evt-9010-${(ereignisZaehler += 1)}`;

function sende({ callId, typ, leitung, srv = umgebung.srv }) {
  const payload = leitung ? { call_control_id: leitung } : {};
  const roh = JSON.stringify({ data: { id: neueKennung(), event_type: typ, payload } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

function verarbeitet(callId) {
  const { stdout } = umgebung.srv;
  return stdout.split(`[vorspann] verarbeitet {"callId":"${callId}"`).length - 1;
}

async function melde(t, { callId, typ, leitung }) {
  const vorher = verarbeitet(callId);
  assert.equal((await sende({ callId, typ, leitung })).status, HTTP_OK);
  await umgebung.srv.warteBis(t, () => verarbeitet(callId) > vorher, [umgebung.attrappe.ereignisse]);
}

async function meldeOhneTakte({ callId, typ, leitung }) {
  const srv = umgebung.ohneTakte;
  assert.equal((await sende({ callId, typ, leitung, srv })).status, HTTP_OK);
  await srv.hintergrund.abwarten();
}

const fristenTakt = () => umgebung.ohneTakte.hintergrund.starte("fristen");

async function taktNachDerWartezeit(callId) {
  await umgebung.ohneTakte.sql(WARTEZEIT_VERGEHT_SQL, [callId, WARTEZEIT_OHNE_TAKTE_MS]);
  await fristenTakt();
}

async function spaetGemeldet(t, { call, leitung, antworten = [] }) {
  telnyx.antworten.set(leitung, [...antworten]);
  await melde(t, { callId: call.id, typ: "call.answered", leitung });
  await umgebung.srv.warteBis(t, () => auflegeBefehle(leitung) >= 1, [umgebung.attrappe.ereignisse]);
}

async function legeSpaeteLeitungAuf({ call, leitung, antworten = [] }) {
  telnyx.antworten.set(leitung, [...antworten]);
  await meldeOhneTakte({ callId: call.id, typ: "call.answered", leitung });
  assert.equal(auflegeBefehle(leitung), 1, "die spaet gemeldete Leitung wird aufgelegt");
}

async function anrufStarten(to) {
  await umgebung.ohneTakte.sql("DELETE FROM leitungsplatz");
  const antwort = await abrufMitFrist(
    `${umgebung.ohneTakte.localUrl}/api/calls`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
    },
  );
  assert.equal(antwort.status, HTTP_OK, "der Anruf startet");
  return (await antwort.json()).callId;
}

test("9010 K1: scheitert im Vorspann das erste Auflegen beider Leitungen mit 500, legt Hermes jede ohne weiteres Ereignis ein zweites Mal auf; nach call.hangup folgt kein weiterer Befehl", GRENZE, async () => {
  const callId = await anrufStarten("+4915112389010");
  const angerufener = `cc_vorspann-${callId}`;
  const elevenLabs = `cc_vorspann-${callId}-el`;
  telnyx.antworten.set(angerufener, [SCHEITERT, { status: HTTP_OK }]);
  telnyx.antworten.set(elevenLabs, [SCHEITERT, { status: HTTP_OK }]);
  const befehle = () => ({ angerufener: auflegeBefehle(angerufener), elevenLabs: auflegeBefehle(elevenLabs) });
  telnyx.wiedergabeScheitert = true;
  try {
    await meldeOhneTakte({ callId, typ: "call.answered", leitung: angerufener });
  } finally {
    telnyx.wiedergabeScheitert = false;
  }
  assert.deepEqual(befehle(), { angerufener: 1, elevenLabs: 1 }, "scheitert die Ansage, geht je Leitung ein Auflegebefehl hinaus");

  await fristenTakt();
  assert.deepEqual(befehle(), { angerufener: 1, elevenLabs: 1 }, "solange die Wartezeit laeuft, folgt fuer keine Leitung ein zweiter Befehl");
  await taktNachDerWartezeit(callId);
  assert.deepEqual(befehle(), { angerufener: 2, elevenLabs: 2 }, "nach der Wartezeit folgt je Leitung genau ein zweiter Befehl");

  await meldeOhneTakte({ callId, typ: "call.hangup", leitung: angerufener });
  await meldeOhneTakte({ callId, typ: "call.hangup", leitung: elevenLabs });
  await taktNachDerWartezeit(callId);
  assert.deepEqual(befehle(), { angerufener: 2, elevenLabs: 2 }, "nach call.hangup geht fuer keine der beiden Leitungen noch ein Befehl hinaus");
});

test("9010 K2: startet Hermes nach einem gescheiterten ersten Auflegen neu, legt die neue Instanz die Leitung auf", GRENZE, async (t) => {
  const leitung = "cc_9010_neustart";
  await spaetGemeldet(t, { call: NEUSTART, leitung, antworten: [SCHEITERT] });
  await umgebung.srv.warteBis(t, () => umgebung.srv.stdout.includes(`[el-vorspann] auflegen fehlgeschlagen call=${NEUSTART.id}:`));

  umgebung.srv = await umgebung.srv.neustart();
  const nachStart = auflegeBefehle(leitung);
  telnyx.antworten.set(leitung, [SCHON_BEENDET]);

  assert.ok(
    (await befehleBis(t, leitung, nachStart + 1)) > nachStart,
    "nach dem Neustart geht fuer die offene Leitung ein Auflegebefehl hinaus",
  );
});

test("9010 K3: kommt nach dem angenommenen Auflegebefehl call.hangup fuer die Leitung, folgt kein weiterer Befehl", GRENZE, async () => {
  const leitung = "cc_9010_aufgelegt_bestaetigt";
  await meldeOhneTakte({ callId: AUFGELEGT_BESTAETIGT.id, typ: "call.answered", leitung });
  assert.equal(auflegeBefehle(leitung), 1, "die spaet gemeldete Leitung wird aufgelegt");

  await meldeOhneTakte({ callId: AUFGELEGT_BESTAETIGT.id, typ: "call.hangup", leitung });
  await taktNachDerWartezeit(AUFGELEGT_BESTAETIGT.id);
  assert.equal(auflegeBefehle(leitung), 1, "nach call.hangup geht auch nach der Wartezeit kein weiterer Auflegebefehl hinaus");
});

for (const { lage, call, leitung, antwort } of [
  { lage: "90018 (schon beendet)", call: SCHON_WEG, leitung: "cc_9010_schon_weg", antwort: SCHON_BEENDET },
  { lage: "90015 (Leitung unbekannt)", call: NIE_GEKANNT, leitung: "cc_9010_nie_gekannt", antwort: UNBEKANNT },
])
  test(`9010 K3: antwortet Telnyx auf das Auflegen mit ${lage}, folgt kein weiterer Befehl`, GRENZE, async () => {
    await legeSpaeteLeitungAuf({ call, leitung, antworten: [antwort] });
    await taktNachDerWartezeit(call.id);
    assert.equal(auflegeBefehle(leitung), 1, "Auflegebefehle nach der Wartezeit");
  });

test("9010 K4: nimmt Telnyx den Auflegebefehl mit 200 an und kommt kein call.hangup, folgt ein weiterer Befehl", GRENZE, async (t) => {
  const leitung = "cc_9010_angenommen";
  await spaetGemeldet(t, { call: ANGENOMMEN, leitung });

  assert.equal(await befehleBis(t, leitung, 2), 2, "ohne call.hangup wird das Auflegen wiederholt");
  await melde(t, { callId: ANGENOMMEN.id, typ: "call.hangup", leitung });
});

test("9108 K9: scheitert das Auflegen einer spaet gemeldeten Leitung zweimal mit 500 und meldet Telnyx beim dritten Mal 90018, gehen genau 3 Befehle hinaus", GRENZE, async () => {
  const leitung = "cc_9108_takt_scheitert";
  await legeSpaeteLeitungAuf({ call: TAKT_SCHEITERT, leitung, antworten: [SCHEITERT, SCHEITERT, SCHON_BEENDET] });
  await taktNachDerWartezeit(TAKT_SCHEITERT.id);
  assert.equal(auflegeBefehle(leitung), 2, "nach dem ersten gescheiterten Befehl folgt ein zweiter");
  await taktNachDerWartezeit(TAKT_SCHEITERT.id);
  assert.equal(auflegeBefehle(leitung), 3, "nach dem zweiten gescheiterten Befehl folgt ein dritter");
  await taktNachDerWartezeit(TAKT_SCHEITERT.id);
  assert.equal(auflegeBefehle(leitung), 3, "nach 90018 auf den dritten Befehl folgt kein vierter");
});

test("9010 K7: eine fremde Leitung zu einem laufenden Anruf, fuer die Ereignisse und call.hangup kommen, wird nie aufgelegt, und der Anruf laeuft weiter", GRENZE, async () => {
  const callId = await anrufStarten("+4915112389011");
  const fremd = "cc_9010_fremd";
  for (const typ of LEITUNG_MELDET_SICH) await meldeOhneTakte({ callId, typ, leitung: fremd });
  await meldeOhneTakte({ callId, typ: "call.hangup", leitung: fremd });

  await taktNachDerWartezeit(callId);
  assert.equal(auflegeBefehle(fremd), 0, "fuer eine Leitung, die Hermes nie auflegen wollte, geht kein Auflegebefehl hinaus");
  const { calls } = await umgebung.ohneTakte.leseSpeicher();
  assert.equal(calls.find((anruf) => anruf.id === callId).status, "active", "die fremde Leitung beendet den Anruf nicht");
});

test("9010 K8: bestaetigt Telnyx das Auflegen auch nach 5 Befehlen nicht, folgt ein sechster", GRENZE, async () => {
  const leitung = "cc_9010_fuenf_versuche";
  await legeSpaeteLeitungAuf({ call: FUENF_VERSUCHE, leitung });
  for (let versuch = 2; versuch <= 5; versuch += 1) await taktNachDerWartezeit(FUENF_VERSUCHE.id);
  assert.equal(auflegeBefehle(leitung), 5, "Ausgangslage: fuenf unbestaetigte Befehle");
  await taktNachDerWartezeit(FUENF_VERSUCHE.id);
  assert.equal(auflegeBefehle(leitung), 6, "die Leitung kostet weiter Geld, also geht das Auflegen weiter");
});
