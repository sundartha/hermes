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
const LANGE_WARTEZEIT_MS = 50_000;
const WARTEZEIT_OHNE_TAKTE_MS = 60_000;
const STILLE_MS = 3 * ERNEUT_MS + 3 * TAKT_MS;
const BEGINN = "2026-01-05T10:00:00.000Z";
const ENDE = "2026-01-05T10:01:00.000Z";
const SCHEITERT = Object.freeze({ status: HTTP_SERVER_FEHLER, code: "10007" });
const SCHON_BEENDET = Object.freeze({ status: HTTP_NICHT_VERARBEITBAR, code: "90018" });
const UNBEKANNT = Object.freeze({ status: HTTP_NICHT_VERARBEITBAR, code: "90015" });
const STUFE_FEHLER = "[stufe:fehler]";
const STUFE_WARNUNG = "[stufe:warnung]";
const GRUND_SERVER_FEHLER = `HTTP ${String(HTTP_SERVER_FEHLER)}`;
const LOGSTUFEN = [
  "const fehler = console.error.bind(console);",
  "const warnung = console.warn.bind(console);",
  `console.error = (...teile) => fehler(${JSON.stringify(STUFE_FEHLER)}, ...teile);`,
  `console.warn = (...teile) => warnung(${JSON.stringify(STUFE_WARNUNG)}, ...teile);`,
].join("\n");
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
const SPAET_GEMELDET = beendet("spaet_gemeldet");
const FUENF_VERSUCHE = beendet("fuenf_versuche");
const TAKT_SCHEITERT = beendet("takt_scheitert");
const WARTEZEIT = beendet("wartezeit");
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
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(LOGSTUFEN)}`,
  };
  const seed = seedState({
    tenants: [MANDANT],
    calls: [NEUSTART, SCHON_WEG, NIE_GEKANNT, ANGENOMMEN, SPAET_GEMELDET, FUENF_VERSUCHE, TAKT_SCHEITERT],
  });
  await Promise.all([
    starteHermesAufTestdatenbank({ env: umgebung.env, seed }).then((srv) => {
      umgebung.srv = srv;
    }),
    starteHermesAufTestdatenbank({
      env: { ...umgebung.env, AUFLEGEN_ERNEUT_MS: String(WARTEZEIT_OHNE_TAKTE_MS) },
      seed: seedState({ tenants: [MANDANT], calls: [AUFGELEGT_BESTAETIGT] }),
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
const logZeilen = () => umgebung.srv.stdout.split("\n");
const zeilenMit = (stufe, ...teile) => logZeilen().filter((zeile) => zeile.includes(stufe) && teile.every((teil) => zeile.includes(teil)));

function verstrichen(ms) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((weiter) => signal.addEventListener("abort", weiter, { once: true }));
}

async function befehleBis(t, leitung, anzahl) {
  await warteAuf(
    () => `${anzahl} Auflegebefehle fuer ${leitung}, bisher ${auflegeBefehle(leitung)}`,
    (signal) => umgebung.srv.warteBis({ signal }, () => auflegeBefehle(leitung) >= anzahl, [umgebung.attrappe.ereignisse]),
    t.signal,
  );
  return auflegeBefehle(leitung);
}

async function bleibtStill(leitung) {
  const vorher = auflegeBefehle(leitung);
  await verstrichen(STILLE_MS);
  return auflegeBefehle(leitung) - vorher;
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

test("9010 K3: antwortet Telnyx auf das Auflegen mit 90018 (schon beendet), folgt kein weiterer Befehl", GRENZE, async (t) => {
  const leitung = "cc_9010_schon_weg";
  await spaetGemeldet(t, { call: SCHON_WEG, leitung, antworten: [SCHON_BEENDET] });

  assert.equal(await bleibtStill(leitung), 0, "nach 90018 geht kein weiterer Auflegebefehl hinaus");
  assert.equal(auflegeBefehle(leitung), 1);
  assert.deepEqual(zeilenMit(STUFE_WARNUNG, leitung), [], "nach 90018 nennt keine Warnung die Leitung, denn sie ist ordnungsgemaess beendet");
  assert.deepEqual(zeilenMit(STUFE_FEHLER, leitung), [], "nach 90018 nennt keine Fehlerzeile die Leitung");
});

test("9010 K3: antwortet Telnyx auf das Auflegen mit 90015 (Leitung unbekannt), folgt kein weiterer Befehl, und im Protokoll steht eine Warnung mit der Leitung, kein Fehler", GRENZE, async (t) => {
  const leitung = "cc_9010_nie_gekannt";
  await spaetGemeldet(t, { call: NIE_GEKANNT, leitung, antworten: [UNBEKANNT] });

  assert.equal(await bleibtStill(leitung), 0, "nach 90015 geht kein weiterer Auflegebefehl hinaus");
  assert.equal(auflegeBefehle(leitung), 1);
  assert.ok(zeilenMit(STUFE_WARNUNG, leitung).length >= 1, `eine Warnung nennt die Leitung ${leitung}`);
  assert.deepEqual(zeilenMit(STUFE_FEHLER, leitung), [], "keine Fehlerzeile nennt die Leitung");
  assert.deepEqual(zeilenMit(STUFE_FEHLER, NIE_GEKANNT.id), [], "keine Fehlerzeile nennt den Anruf");
});

test("9010 K4: nimmt Telnyx den Auflegebefehl mit 200 an und kommt kein call.hangup, folgt ein weiterer Befehl", GRENZE, async (t) => {
  const leitung = "cc_9010_angenommen";
  await spaetGemeldet(t, { call: ANGENOMMEN, leitung });

  assert.equal(await befehleBis(t, leitung, 2), 2, "ohne call.hangup wird das Auflegen wiederholt");
  await melde(t, { callId: ANGENOMMEN.id, typ: "call.hangup", leitung });
});

test("9010 K6: scheitert das Auflegen einer spaet gemeldeten Leitung zu einem beendeten Anruf mit 500, geht spaeter ein zweiter Befehl hinaus, und der erste Fehler steht im Protokoll", GRENZE, async (t) => {
  const leitung = "cc_9010_spaet_gemeldet";
  await spaetGemeldet(t, { call: SPAET_GEMELDET, leitung, antworten: [SCHEITERT, SCHON_BEENDET] });
  await umgebung.srv.warteBis(t, () => umgebung.srv.stdout.includes(`[el-vorspann] auflegen fehlgeschlagen call=${SPAET_GEMELDET.id}:`));

  assert.equal(await befehleBis(t, leitung, 2), 2, "die spaet gemeldete Leitung wird ein zweites Mal aufgelegt");
  assert.equal(await bleibtStill(leitung), 0, "nach 90018 auf den zweiten Befehl folgt kein dritter");
});

async function uhrzeitVonHermes(srv) {
  const [[{ jetzt }]] = await srv.ueberHermesVerbindung(["SELECT now()::text AS jetzt"]);
  return jetzt;
}

test("9029: scheitert das Auflegen, ist die Leitung sofort wieder frei und nach genau der eingestellten Wartezeit AUFLEGEN_ERNEUT_MS erneut faellig", GRENZE, async (t) => {
  const leitung = "cc_9029_wartezeit";
  telnyx.antworten.set(leitung, [SCHEITERT]);
  const srv = await starteHermesAufTestdatenbank({
    env: { ...umgebung.env, AUFLEGEN_ERNEUT_MS: String(LANGE_WARTEZEIT_MS) },
    seed: seedState({ tenants: [MANDANT], calls: [WARTEZEIT] }),
  });
  t.after(() => srv.stop());
  const vorher = await uhrzeitVonHermes(srv);

  assert.equal((await sende({ callId: WARTEZEIT.id, typ: "call.answered", leitung, srv })).status, HTTP_OK);
  await srv.warteBis(t, () => srv.stdout.includes(`[el-vorspann] auflegen fehlgeschlagen call=${WARTEZEIT.id}:`));
  const nachher = await uhrzeitVonHermes(srv);

  const { rows } = await srv.sql(
    `SELECT lease_bis IS NULL AS frei,
       faellig_um >= $2::timestamptz + $3 * interval '1 millisecond' AS nicht_zu_frueh,
       faellig_um <= $4::timestamptz + $3 * interval '1 millisecond' AS nicht_zu_spaet
     FROM leitung_auflegen WHERE leitung = $1`,
    [leitung, vorher, LANGE_WARTEZEIT_MS, nachher],
  );
  assert.deepEqual(
    rows,
    [{ frei: true, nicht_zu_frueh: true, nicht_zu_spaet: true }],
    "eine gesperrte oder zu spaet faellige Leitung bleibt laenger offen als eingestellt und kostet Geld",
  );
});

test("9108 K9: scheitert das Auflegen zweimal mit 500 und meldet Telnyx beim dritten Mal 90018, nennen Fehlerzeile und Warnung den Grund, und es gehen genau 3 Befehle hinaus", GRENZE, async (t) => {
  const leitung = "cc_9108_takt_scheitert";
  await spaetGemeldet(t, { call: TAKT_SCHEITERT, leitung, antworten: [SCHEITERT, SCHEITERT, SCHON_BEENDET] });

  assert.equal(await befehleBis(t, leitung, 3), 3, "nach zwei gescheiterten Befehlen folgt ein dritter");
  assert.equal(await bleibtStill(leitung), 0, "nach 90018 auf den dritten Befehl folgt kein vierter");

  const fehlerzeilen = zeilenMit(STUFE_FEHLER, TAKT_SCHEITERT.id, GRUND_SERVER_FEHLER);
  assert.ok(fehlerzeilen.length >= 1, `eine Fehlerzeile nennt den Anruf und den Grund ${GRUND_SERVER_FEHLER}:\n${zeilenMit(STUFE_FEHLER, TAKT_SCHEITERT.id).join("\n")}`);
  const warnungen = zeilenMit(STUFE_WARNUNG, leitung, TAKT_SCHEITERT.id, GRUND_SERVER_FEHLER);
  assert.ok(warnungen.length >= 1, `eine Warnung nennt Leitung, Anruf und den Grund ${GRUND_SERVER_FEHLER} der gescheiterten Wiederholung:\n${zeilenMit(STUFE_WARNUNG, leitung).join("\n")}`);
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

test("9010 K8: ist das Auflegen nach 5 Versuchen nicht bestaetigt, steht genau eine Fehlerzeile mit Leitung und Anruf im Protokoll, und die Versuche gehen weiter", GRENZE, async (t) => {
  const leitung = "cc_9010_fuenf_versuche";
  await spaetGemeldet(t, { call: FUENF_VERSUCHE, leitung });

  assert.ok((await befehleBis(t, leitung, 6)) >= 6, "nach dem fuenften unbestaetigten Versuch folgt ein sechster");
  const fehlerzeilen = zeilenMit(STUFE_FEHLER, leitung, FUENF_VERSUCHE.id);
  assert.equal(fehlerzeilen.length, 1, `genau eine Fehlerzeile nennt Leitung und Anruf:\n${fehlerzeilen.join("\n")}`);
  await melde(t, { callId: FUENF_VERSUCHE.id, typ: "call.hangup", leitung });
});
