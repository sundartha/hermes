import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { warteAufErgebnis } from "../gemeinsam/instanz-ausgabe.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { starteAttrappe } from "./attrappen-server.js";

const ZEITGRENZE_MS = 120_000;
const WAHLFRIST_MS = 8_000;
const HTTP_OK = 200;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_SERVER_FEHLER = 500;
const HTTP_NICHT_ERREICHBAR = 503;
const AUDIO_BYTES = 200_000;
const WAHL_PFAD = "/v2/calls";
const ZIEL_FRIST = "+4915112387831";
const ZIEL_AKTIV = "+4915112387832";
const PLAETZE_FRUEHERER_ANRUFE_FREI_SQL = "DELETE FROM leitungsplatz";
const BEGINN = "2026-01-05T10:00:00.000Z";
const ENDE = "2026-01-05T10:01:00.000Z";
const ENDZUSTAENDE = ["failed", "cancelled", "completed"];
const LEITUNG_MELDET_SICH = [
  { typ: "call.initiated", name: "angelegt" },
  { typ: "call.ringing", name: "klingelt" },
  { typ: "call.answered", name: "abgehoben" },
  { typ: "call.playback.ended", name: "wiedergabe_ende" },
];

const anruf = (name, extra = {}) =>
  seedCall({
    id: `call_8783_${name}`,
    provider: "telnyx",
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    ...extra,
  });
const beendet = (name, extra = {}) => anruf(name, { status: "failed", failureReason: "network", startedAt: BEGINN, endedAt: ENDE, billedAt: ENDE, ...extra });

const JE_ENDZUSTAND = ENDZUSTAENDE.flatMap((status) =>
  LEITUNG_MELDET_SICH.map((meldung) => ({
    ...meldung,
    status,
    call: beendet(`${status}_${meldung.name}`, { status, failureReason: status === "failed" ? "network" : null }),
  })),
);
const EL_LEITUNG = beendet("el", { callControlId: "cc_8783_bekannter_angerufener" });
const DOPPELT = beendet("doppelt");
const SCHON_WEG = beendet("schon_weg");
const AUFLEGEN_SCHEITERT = beendet("auflegen_scheitert");
const NICHTS_ZU_TUN = beendet("nichts_zu_tun");
const AKTIV_OHNE_ZUSTAND = anruf("aktiv_ohne_zustand");

const umgebung = {};
const telnyx = { befehle: [], auflegenAntwort: null, auflegenWartet: null, wahlWartet: null, wahlBrichtAb: false, elWahlWartet: null };

const leseRumpf = async (anfrage) => {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  return Buffer.concat(teile).toString();
};

const json = (antwort, status, rumpf) => {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(JSON.stringify(rumpf));
};

async function beantworteWahl(antwort, auftrag) {
  const zuElevenLabs = auftrag.endsWith("-el");
  await (zuElevenLabs ? telnyx.elWahlWartet : telnyx.wahlWartet);
  if (!zuElevenLabs && telnyx.wahlBrichtAb) return antwort.destroy();
  return json(antwort, HTTP_OK, { data: { call_control_id: `cc_${auftrag}` } });
}

async function beantworte(anfrage, antwort) {
  const rumpf = await leseRumpf(anfrage);
  if (anfrage.url.startsWith("/v1/text-to-speech/")) {
    antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return antwort.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  if (anfrage.url.startsWith(WAHL_PFAD)) {
    telnyx.befehle.push(anfrage.url);
    umgebung.attrappe.ereignisse.emit("aenderung");
  }
  if (anfrage.url === WAHL_PFAD) return beantworteWahl(antwort, JSON.parse(rumpf).command_id);
  if (anfrage.url.endsWith("/actions/hangup")) await telnyx.auflegenWartet;
  if (anfrage.url.endsWith("/actions/hangup") && telnyx.auflegenAntwort) {
    const { status, code } = telnyx.auflegenAntwort;
    return json(antwort, status, { errors: [{ code, title: "Fehler" }] });
  }
  return json(antwort, HTTP_OK, { data: { result: "ok" } });
}

before(async () => {
  umgebung.attrappe = await starteAttrappe(beantworte);
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv("agent_8783"),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_8783",
    ELEVENLABS_API_KEY: "test-key-8783",
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_8783",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: "KEYtest-8783",
    TELNYX_CONNECTION_ID: "conn_8783",
    TELNYX_ACCOUNT_SID: "acct_8783",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
  };
  const seed = seedState({
    tenants: [{ id: seedCall().tenantId, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }],
    calls: [...JE_ENDZUSTAND.map(({ call }) => call), EL_LEITUNG, DOPPELT, SCHON_WEG, AUFLEGEN_SCHEITERT, NICHTS_ZU_TUN, AKTIV_OHNE_ZUSTAND],
  });
  umgebung.srv = await starteHermesAufTestdatenbank({ env, seed });
  await umgebung.srv.hintergrund.anhalten();
  await uhrAnhalten(umgebung.srv);
});

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [umgebung.attrappe.ereignisse]);
const auflegen = (leitung) => `/v2/calls/${leitung}/actions/hangup`;
async function anrufMit(passt) {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.find(passt);
}
const anrufIn = (id) => anrufMit((eintrag) => eintrag.id === id);
const auflegenFehlgeschlagen = (callId) => umgebung.srv.stdout.includes(`[el-vorspann] auflegen fehlgeschlagen call=${callId}:`);

async function abschluss(id) {
  const { status, failureReason, endedAt, billedAt } = await anrufIn(id);
  return { status, failureReason, endedAt, billedAt };
}

let ereignisZaehler = 0;
const neueKennung = () => `evt-8783-${(ereignisZaehler += 1)}`;

function sende(callId, typ, { leitung, status, id = neueKennung() }) {
  const payload = leitung ? { call_control_id: leitung, status } : {};
  const roh = JSON.stringify({ data: { id, event_type: typ, payload } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

function verarbeitet(callId) {
  const { stdout } = umgebung.srv;
  return stdout.split(`[vorspann] verarbeitet {"callId":"${callId}"`).length - 1;
}

async function melde(t, callId, { typ, ...ziel }) {
  const vorher = verarbeitet(callId);
  assert.equal((await sende(callId, typ, ziel)).status, HTTP_OK);
  await warteAuf(t, () => verarbeitet(callId) > vorher);
}

function befehleSeitJetztOhneWiederholtesAuflegenFruehererLeitungen() {
  const vorher = telnyx.befehle.length;
  const frueherAufgelegt = new Set(telnyx.befehle.filter((pfad) => pfad.endsWith("/actions/hangup")));
  return () => telnyx.befehle.slice(vorher).filter((pfad) => !frueherAufgelegt.has(pfad));
}

async function befehleWaehrend(lauf) {
  const befehle = befehleSeitJetztOhneWiederholtesAuflegenFruehererLeitungen();
  await lauf();
  return befehle();
}

async function anrufStarten(to) {
  await umgebung.srv.sql(PLAETZE_FRUEHERER_ANRUFE_FREI_SQL);
  return abrufMitFrist(
    `${umgebung.srv.localUrl}/api/calls`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
    },
  );
}

test("8783: antwortet Telnyx erst nach der Wahlfrist und der Angerufene hebt dann ab, legt Hermes genau seine Leitung auf und der Anruf bleibt failed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const leitung = "cc_8783_nach_frist";
  const { callId, antwort } = await starteMitHaengenderWahl(t, ZIEL_FRIST, { ausgang: WAHL_AUSGANG.FRIST });
  assert.equal(antwort.status, HTTP_SERVER_FEHLER);
  await umgebung.srv.hintergrund.abwarten();
  const vorher = await abschluss(callId);
  assert.equal(vorher.status, "failed");
  const befehle = await befehleWaehrend(() => melde(t, callId, { typ: "call.answered", leitung }));
  assert.deepEqual(befehle, [auflegen(leitung)], "nur Auflegen, keine Ansage und keine Wahl zu ElevenLabs");
  assert.deepEqual(await abschluss(callId), vorher);
});

for (const { typ, status, call } of JE_ENDZUSTAND) {
  test(`8783: meldet sich eine unbekannte Leitung mit ${typ} zu einem Anruf mit Status ${status}, wird genau sie aufgelegt und der Anruf bleibt unveraendert`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const leitung = `cc_unbekannt_${call.id}`;
    const vorher = await abschluss(call.id);
    assert.equal(vorher.status, status);
    const befehle = await befehleWaehrend(() => melde(t, call.id, { typ, leitung }));
    assert.deepEqual(befehle, [auflegen(leitung)]);
    assert.deepEqual(await abschluss(call.id), vorher);
  });
}

test("8783: nimmt ElevenLabs erst nach dem Ende des Anrufs ab, wird genau die ElevenLabs-Leitung aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const leitung = "cc_8783_el_spaet";
  const vorher = await abschluss(EL_LEITUNG.id);
  const befehle = await befehleWaehrend(() => melde(t, EL_LEITUNG.id, { typ: "call.answered", leitung }));
  assert.deepEqual(befehle, [auflegen(leitung)]);
  assert.deepEqual(await abschluss(EL_LEITUNG.id), vorher);
});

test("8783: stellt Telnyx dieselbe Meldung zu einem beendeten Anruf zweimal zu, wird die Leitung aufgelegt und der Anruf bleibt unveraendert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ziel = { leitung: "cc_8783_doppelt", id: neueKennung() };
  const vorher = await abschluss(DOPPELT.id);
  const befehle = await befehleWaehrend(async () => {
    await melde(t, DOPPELT.id, { typ: "call.answered", ...ziel });
    assert.equal((await sende(DOPPELT.id, "call.answered", ziel)).status, HTTP_OK);
  });
  assert.deepEqual([...new Set(befehle)], [auflegen(ziel.leitung)]);
  assert.deepEqual(await abschluss(DOPPELT.id), vorher);
});

test("8783: ist die Leitung eines beendeten Anrufs beim Auflegen schon weg (90018), steht kein Fehler im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const leitung = "cc_8783_schon_weg";
  const vorher = await abschluss(SCHON_WEG.id);
  telnyx.auflegenAntwort = { status: HTTP_NICHT_VERARBEITBAR, code: "90018" };
  try {
    const befehle = await befehleWaehrend(() => melde(t, SCHON_WEG.id, { typ: "call.answered", leitung }));
    assert.deepEqual(befehle, [auflegen(leitung)]);
  } finally {
    telnyx.auflegenAntwort = null;
  }
  assert.ok(!auflegenFehlgeschlagen(SCHON_WEG.id), umgebung.srv.stdout);
  assert.deepEqual(await abschluss(SCHON_WEG.id), vorher);
});

test("8783: scheitert das Auflegen der Leitung eines beendeten Anrufs, steht das im Log, der Anruf bleibt unveraendert und der Server laeuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const leitung = "cc_8783_auflegen_scheitert";
  const vorher = await abschluss(AUFLEGEN_SCHEITERT.id);
  telnyx.auflegenAntwort = { status: HTTP_SERVER_FEHLER, code: "99" };
  try {
    const befehle = await befehleWaehrend(() => melde(t, AUFLEGEN_SCHEITERT.id, { typ: "call.answered", leitung }));
    assert.deepEqual(befehle, [auflegen(leitung)]);
    await warteAuf(t, () => auflegenFehlgeschlagen(AUFLEGEN_SCHEITERT.id));
  } finally {
    telnyx.auflegenAntwort = null;
  }
  assert.deepEqual(await abschluss(AUFLEGEN_SCHEITERT.id), vorher);
  assert.equal((await abrufMitFrist(`${umgebung.srv.localUrl}/healthz`)).status, HTTP_OK);
});

for (const { fall, typ, leitung } of [
  { fall: "ein Aufgelegt", typ: "call.hangup", leitung: "cc_8783_aufgelegt" },
  { fall: "eine Meldung ohne Leitungskennung", typ: "call.answered" },
  { fall: "eine Verbindungsmeldung", typ: "call.bridged", leitung: "cc_8783_verbunden" },
]) {
  test(`8783: ${fall} (${typ}) zu einem beendeten Anruf loest keinen Befehl an Telnyx aus`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const vorher = await abschluss(NICHTS_ZU_TUN.id);
    const befehle = await befehleWaehrend(() => melde(t, NICHTS_ZU_TUN.id, { typ, leitung }));
    assert.deepEqual(befehle, []);
    assert.deepEqual(await abschluss(NICHTS_ZU_TUN.id), vorher);
  });
}

async function fremdeLeitungMeldetSich(t, callId) {
  const befehle = await befehleWaehrend(async () => {
    for (const { typ } of LEITUNG_MELDET_SICH) await melde(t, callId, { typ, leitung: "cc_8783_fremd" });
  });
  assert.deepEqual(befehle, []);
  assert.equal((await anrufIn(callId)).status, "active");
}

test("8783: meldet sich eine fremde Leitung zu einem laufenden Anruf, wird nichts aufgelegt und der Anruf laeuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { callId } = await (await anrufStarten(ZIEL_AKTIV)).json();
  await fremdeLeitungMeldetSich(t, callId);
});

test("8783: meldet sich eine fremde Leitung zu einem laufenden Anruf ohne gespeicherten Aufbau, wird nichts aufgelegt und der Anruf laeuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  await fremdeLeitungMeldetSich(t, AKTIV_OHNE_ZUSTAND.id);
});

const WAHL_AUSGANG = { FRIST: "frist", ABBRUCH: "abbruch", GELINGT: "gelingt" };
const angerufenerVon = (callId) => `cc_vorspann-${callId}`;
const elevenLabsVon = (callId) => `cc_vorspann-${callId}-el`;
const aktion = (leitung, name) => `/v2/calls/${leitung}/actions/${name}`;
const nurAuflegen = (befehle) => befehle.filter((pfad) => pfad.endsWith("/actions/hangup"));
function klingelnGemessen(callId) {
  const zeilen = umgebung.srv.stdout.split("\n");
  return zeilen.some((zeile) => zeile.includes("auftrag_bis_klingeln") && zeile.endsWith(`call=${callId}`));
}

function halteZurueck(feld) {
  let freigeben;
  telnyx[feld] = new Promise((resolve) => (freigeben = resolve));
  return () => {
    telnyx[feld] = null;
    freigeben();
  };
}

async function starteMitHaengenderWahl(t, to, { ausgang, waehrend }) {
  const befehle = befehleSeitJetztOhneWiederholtesAuflegenFruehererLeitungen();
  const freigeben = halteZurueck("wahlWartet");
  try {
    const start = anrufStarten(to);
    const ohneWahlBeantwortet = start.then(({ status }) => assert.ok(befehle().includes(WAHL_PFAD), `Start ohne Wahl mit ${status} beantwortet`));
    await Promise.race([warteAuf(t, () => befehle().includes(WAHL_PFAD)), ohneWahlBeantwortet]);
    const { id: callId } = await anrufMit((eintrag) => eintrag.to === to);
    await waehrend?.(callId);
    assert.deepEqual(nurAuflegen(befehle()), [], "solange die Wahl laeuft, wird nichts aufgelegt");
    telnyx.wahlBrichtAb = ausgang === WAHL_AUSGANG.ABBRUCH;
    if (ausgang === WAHL_AUSGANG.FRIST) await uhrVorstellen(umgebung.srv, WAHLFRIST_MS);
    else freigeben();
    return { callId, antwort: await start, befehle };
  } finally {
    freigeben();
    telnyx.wahlBrichtAb = false;
  }
}

async function pruefeAufgelegt(t, befehle, leitungen) {
  const erwartet = leitungen.map(auflegen).sort();
  const aufgelegt = () => nurAuflegen(befehle()).sort();
  await warteAufErgebnis(
    () => `Auflegen nach der gescheiterten Wahl, erwartet ${JSON.stringify(erwartet)}, erhalten ${JSON.stringify(aufgelegt())}`,
    () => warteAuf(t, () => aufgelegt().length >= erwartet.length),
    t.signal,
  );
  await umgebung.srv.hintergrund.abwarten();
  assert.deepEqual(aufgelegt(), erwartet, "nach der gescheiterten Wahl wird jede bekannte Leitung genau einmal aufgelegt");
}

test("8783: meldet Telnyx die Leitung als angelegt und laeuft die Wahl dann in die Frist, wird genau diese Leitung einmal aufgelegt und der Anruf ist failed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const leitung = "cc_8783_angelegt_vor_frist";
  const { callId, antwort, befehle } = await starteMitHaengenderWahl(t, "+4915112387833", {
    ausgang: WAHL_AUSGANG.FRIST,
    waehrend: (id) => melde(t, id, { typ: "call.initiated", leitung }),
  });
  assert.equal(antwort.status, HTTP_SERVER_FEHLER);
  await pruefeAufgelegt(t, befehle, [leitung]);
  await melde(t, callId, { typ: "call.hangup", leitung });
  assert.deepEqual(befehle(), [WAHL_PFAD, auflegen(leitung)]);
  assert.equal((await anrufIn(callId)).status, "failed");
});

test("8783: hat der Angerufene schon abgehoben, wenn die Wahl scheitert, werden seine Leitung und die zu ElevenLabs aufgelegt und der Anruf ist failed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const leitung = "cc_8783_abgehoben_vor_scheitern";
  const { callId, antwort, befehle } = await starteMitHaengenderWahl(t, "+4915112387834", {
    ausgang: WAHL_AUSGANG.ABBRUCH,
    waehrend: async (id) => {
      await melde(t, id, { typ: "call.answered", leitung });
      assert.equal((await anrufIn(id)).elCallControlId, elevenLabsVon(id));
    },
  });
  assert.equal(antwort.status, HTTP_SERVER_FEHLER);
  await pruefeAufgelegt(t, befehle, [leitung, elevenLabsVon(callId)]);
  assert.equal((await anrufIn(callId)).status, "failed");
});

test("8783: scheitert die Wahl, bevor sich eine Leitung gemeldet hat, geht kein Auflegebefehl hinaus und der Anruf ist failed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { callId, antwort, befehle } = await starteMitHaengenderWahl(t, "+4915112387835", { ausgang: WAHL_AUSGANG.ABBRUCH });
  assert.equal(antwort.status, HTTP_SERVER_FEHLER);
  await melde(t, callId, { typ: "call.hangup", leitung: "cc_8783_nie_gemeldet" });
  assert.deepEqual(befehle(), [WAHL_PFAD]);
  assert.equal((await anrufIn(callId)).status, "failed");
});

test("8783: antwortet Telnyx auch auf das Auflegen nicht, erfaehrt der Kunde trotzdem sofort, dass der Start gescheitert ist", { timeout: ZEITGRENZE_MS }, async (t) => {
  const leitung = "cc_8783_auflegen_haengt";
  const freigeben = halteZurueck("auflegenWartet");
  try {
    const { antwort, befehle } = await starteMitHaengenderWahl(t, "+4915112387836", {
      ausgang: WAHL_AUSGANG.ABBRUCH,
      waehrend: (id) => melde(t, id, { typ: "call.initiated", leitung }),
    });
    assert.equal(antwort.status, HTTP_SERVER_FEHLER);
    freigeben();
    await pruefeAufgelegt(t, befehle, [leitung]);
  } finally {
    freigeben();
  }
});

async function fuehreBisVerbindung(t, callId) {
  await melde(t, callId, { typ: "call.playback.ended", leitung: angerufenerVon(callId), status: "completed" });
  await melde(t, callId, { typ: "call.answered", leitung: elevenLabsVon(callId) });
  const { status, bridgedAt } = await anrufIn(callId);
  assert.equal(status, "active");
  assert.ok(bridgedAt, "der Angerufene ist mit ElevenLabs verbunden");
}

const befehleBisVerbindung = (callId) => [WAHL_PFAD, WAHL_PFAD, aktion(angerufenerVon(callId), "playback_start"), aktion(angerufenerVon(callId), "bridge")].sort();

const zumAnruf = (befehle, callId) => befehle.filter((pfad) => pfad === WAHL_PFAD || (pfad.includes(callId) && pfad.includes("/actions/")));

test("8783: meldet Telnyx die Leitung als angelegt und gelingt die Wahl, laeuft der Anruf ohne Auflegen bis zur Verbindung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { callId, antwort, befehle } = await starteMitHaengenderWahl(t, "+4915112387837", {
    ausgang: WAHL_AUSGANG.GELINGT,
    waehrend: (id) => melde(t, id, { typ: "call.initiated", leitung: angerufenerVon(id) }),
  });
  assert.equal(antwort.status, HTTP_OK);
  assert.deepEqual(zumAnruf(befehle(), callId), [WAHL_PFAD]);
  assert.ok(!klingelnGemessen(callId), "angelegt zaehlt nicht als Klingeln");
  await melde(t, callId, { typ: "call.answered", leitung: angerufenerVon(callId) });
  await fuehreBisVerbindung(t, callId);
  assert.deepEqual(zumAnruf(befehle(), callId).sort(), befehleBisVerbindung(callId));
});

test("8783: meldet Telnyx die Leitung zu ElevenLabs als angelegt, laufen Ansage und Verbindung weiter ueber den Angerufenen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const befehle = befehleSeitJetztOhneWiederholtesAuflegenFruehererLeitungen();
  const { callId } = await (await anrufStarten("+4915112387838")).json();
  const abgehobenVerarbeitet = () => umgebung.srv.stdout.includes(`[vorspann] verarbeitet {"callId":"${callId}","ereignis":"abgehoben"}`);
  const freigeben = halteZurueck("elWahlWartet");
  try {
    assert.equal((await sende(callId, "call.answered", { leitung: angerufenerVon(callId) })).status, HTTP_OK);
    await warteAuf(t, () => befehle().filter((pfad) => pfad === WAHL_PFAD).length === 2);
    await melde(t, callId, { typ: "call.initiated", leitung: elevenLabsVon(callId) });
  } finally {
    freigeben();
  }
  await warteAuf(t, abgehobenVerarbeitet);
  await fuehreBisVerbindung(t, callId);
  assert.deepEqual(zumAnruf(befehle(), callId).sort(), befehleBisVerbindung(callId));
});

const CALLEE_SPERRE_FUNKTION_SQL = `CREATE FUNCTION callee_gesperrt_8823() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'callee gesperrt'; END $$`;
const calleeSperreSql = (callId) =>
  `CREATE TRIGGER callee_gesperrt_8823 BEFORE UPDATE OF callee_id ON vorspann_zustand FOR EACH ROW WHEN (OLD.call_id = '${callId}') EXECUTE FUNCTION callee_gesperrt_8823()`;
const CALLEE_SPERRE_WEG_SQL = ["DROP TRIGGER IF EXISTS callee_gesperrt_8823 ON vorspann_zustand", "DROP FUNCTION IF EXISTS callee_gesperrt_8823()"];
const INSTANZ_ANHANG = /^( instanz=\S+)?$/;

function zustandFehlerzeile(callId) {
  const anfang = `[el-vorspann] zustand fehlgeschlagen call=${callId}: callee gesperrt`;
  const zeilen = umgebung.srv.stdout.split("\n");
  return zeilen.some((zeile) => zeile.startsWith(anfang) && INSTANZ_ANHANG.test(zeile.slice(anfang.length)));
}

async function mitCalleeSperre(callId, lauf) {
  await umgebung.srv.sql(CALLEE_SPERRE_FUNKTION_SQL);
  try {
    await umgebung.srv.sql(calleeSperreSql(callId));
    await lauf();
  } finally {
    for (const anweisung of CALLEE_SPERRE_WEG_SQL) await umgebung.srv.sql(anweisung);
  }
}

test("8823: scheitert das Merken der als angelegt gemeldeten Leitung, bekommt Telnyx 503, eine Fehlerzeile mit Schritt, Anruf und Fehlertext steht im Log und der Server laeuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  let gemeldet;
  await starteMitHaengenderWahl(t, "+4915112387839", {
    ausgang: WAHL_AUSGANG.GELINGT,
    waehrend: async (id) => {
      gemeldet = id;
      await mitCalleeSperre(id, async () => {
        assert.equal((await sende(id, "call.initiated", { leitung: "cc_8823_gesperrt" })).status, HTTP_NICHT_ERREICHBAR);
      });
    },
  });
  assert.ok(zustandFehlerzeile(gemeldet), umgebung.srv.stdout);
  assert.equal((await abrufMitFrist(`${umgebung.srv.localUrl}/healthz`)).status, HTTP_OK);
});

test("9467: liess sich die als angelegt gemeldete Leitung erst nicht merken und stellt Telnyx die Meldung erneut zu, wird genau diese Leitung aufgelegt, wenn die Wahl dann in die Frist laeuft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ziel = { leitung: "cc_9467_erneut_gemeldet", id: neueKennung() };
  const { callId, befehle } = await starteMitHaengenderWahl(t, "+4915112387841", {
    ausgang: WAHL_AUSGANG.FRIST,
    waehrend: async (id) => {
      await mitCalleeSperre(id, async () => {
        assert.equal((await sende(id, "call.initiated", ziel)).status, HTTP_NICHT_ERREICHBAR);
      });
      await melde(t, id, { typ: "call.initiated", ...ziel });
    },
  });
  await pruefeAufgelegt(t, befehle, [ziel.leitung]);
  assert.equal((await anrufIn(callId)).status, "failed");
});

test("8823: meldet Telnyx angelegt erst ohne Leitungskennung und dann mit Leitung und laeuft die Wahl in die Frist, wird genau diese Leitung einmal aufgelegt und der Anruf ist failed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const leitung = "cc_8823_nach_leerer_meldung";
  const { callId, antwort, befehle } = await starteMitHaengenderWahl(t, "+4915112387840", {
    ausgang: WAHL_AUSGANG.FRIST,
    waehrend: async (id) => {
      await melde(t, id, { typ: "call.initiated" });
      await melde(t, id, { typ: "call.initiated", leitung });
    },
  });
  assert.equal(antwort.status, HTTP_SERVER_FEHLER);
  await pruefeAufgelegt(t, befehle, [leitung]);
  assert.equal((await anrufIn(callId)).status, "failed");
});
