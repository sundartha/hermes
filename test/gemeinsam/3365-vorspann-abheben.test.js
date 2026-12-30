import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";

import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  OWNER_TEST_FIRST_NAME,
  makeTelnyxSigner,
  nowSeconds,
  seedState,
} from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const MANDANTEN_ANZAHL = 24;
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVER_FEHLER = 500;
const NUMMER_PRAEFIX = "+4915112360";
const EINMAL = 1;
const AGENT_ID = "agent_3365_h2a3";
const OBJECTIVE = "Termin am Donnerstag vereinbaren";
const TTS_PFAD = "/v1/text-to-speech/";
const WAHL_PFAD = "/v2/calls";
const AKTION_PFAD = "/v2/calls/";
const APP_ID = "cc_app_3365";
const FREMDE_ID = "cc_fremd_3365";
const UNBEKANNTER_ANRUF = "gibt-es-nicht";
const TELNYX_KEY = "KEYtest-3365";
const EL_KEY = "test-key-3365";
const TRAEGER_SID = "v3:ob-3365-h2a3";
const AUDIO_BYTES = 200_000;
const PUBLIC_URL = "https://agent.test";
const SIP_PASSWORT = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_PASSWORD;
const FEHLER_DETAIL = "detail-mit-geheimnis";
const ANNAHME_SCHEITERT_SQL = [
  "CREATE OR REPLACE FUNCTION annahme_speichern_scheitert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'annahme speichern scheitert'; END $$",
  `CREATE TRIGGER annahme_speichern_scheitert BEFORE UPDATE OF answered_at ON call FOR EACH ROW
    WHEN (NEW.answered_at IS DISTINCT FROM OLD.answered_at) EXECUTE FUNCTION annahme_speichern_scheitert()`,
];
const KENNUNG_SCHEITERT_SQL = [
  "CREATE OR REPLACE FUNCTION kennung_speichern_scheitert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'kennung speichern scheitert'; END $$",
  `CREATE TRIGGER kennung_speichern_scheitert BEFORE UPDATE OF call_control_id ON call FOR EACH ROW
    WHEN (NEW.call_control_id IS DISTINCT FROM OLD.call_control_id) EXECUTE FUNCTION kennung_speichern_scheitert()`,
];
const KENNUNG_WIEDER_SQL = ["DROP TRIGGER IF EXISTS kennung_speichern_scheitert ON call", "DROP FUNCTION IF EXISTS kennung_speichern_scheitert()"];
const ANNAHME_WIEDER_SQL = ["DROP TRIGGER IF EXISTS annahme_speichern_scheitert ON call", "DROP FUNCTION IF EXISTS annahme_speichern_scheitert()"];

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [umgebung.attrappe.ereignisse]);
const koerper = (anfrage) => JSON.parse(anfrage.roh);
const beinVon = (callId) => `cc_callee_${callId}`;
const nachPfad = (attrappe, pfad) => attrappe.anfragen.filter((anfrage) => anfrage.method === "POST" && anfrage.path === pfad);
const wahlen = (attrappe, callId) => nachPfad(attrappe, WAHL_PFAD).filter((anfrage) => koerper(anfrage).command_id.endsWith(callId));
const aktionen = (attrappe, bein, aktion) => nachPfad(attrappe, `${AKTION_PFAD}${bein}/actions/${aktion}`);
const alleAktionen = (attrappe, callId) => {
  const beine = [beinVon(callId), FREMDE_ID, beinVon(UNBEKANNTER_ANRUF)];
  return attrappe.anfragen.filter(({ path }) => path.includes("/actions/") && beine.some((bein) => path.startsWith(`${AKTION_PFAD}${bein}`)));
};

async function antworteWahl(res, anfrage, steuerung) {
  await steuerung.wahlWartet;
  const callId = koerper(anfrage).command_id.replace(/^vorspann-/, "");
  if (steuerung.dialFehler) {
    res.writeHead(HTTP_UNPROCESSABLE, { "content-type": "application/json" });
    return res.end(JSON.stringify({ errors: [{ code: "10015", title: "Invalid", detail: FEHLER_DETAIL }] }));
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  res.end(JSON.stringify({ data: { call_control_id: beinVon(callId) } }));
}

async function starteAttrappe() {
  const anfragen = [];
  const ereignisse = new EventEmitter();
  const steuerung = {};
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", async () => {
      anfragen.push({ method: req.method, path: req.url, roh });
      ereignisse.emit("aenderung");
      if (req.url.startsWith(TTS_PFAD)) {
        res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
        return res.end(Buffer.alloc(AUDIO_BYTES, 1));
      }
      if (req.url === WAHL_PFAD) return antworteWahl(res, anfragen.at(-1), steuerung);
      if (req.url.endsWith("/actions/playback_start")) await steuerung.playbackWartet;
      const fehler = [["/actions/playback_start", steuerung.playbackFehler], ["/actions/hangup", steuerung.hangupFehler]].find(([ende, an]) => an && req.url.endsWith(ende));
      if (fehler) {
        res.writeHead(HTTP_SERVER_FEHLER, { "content-type": "application/json" });
        return res.end(JSON.stringify({ errors: [{ code: "99", title: "Fehler" }] }));
      }
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { sid: TRAEGER_SID, result: "ok" } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    anfragen,
    ereignisse,
    steuerung,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const umgebung = {};

before(async () => {
  umgebung.mandanten = vorspannMandanten({ kennung: "abheben", anzahl: MANDANTEN_ANZAHL, angaben: { ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME } });
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: {
      ...elInboundInitSpawnEnv(AGENT_ID),
      ...umgebung.mandanten.env,
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      TELNYX_CALL_CONTROL_APP_ID: APP_ID,
      ELEVENLABS_API_KEY: EL_KEY,
      ELEVENLABS_API_BASE: umgebung.attrappe.url,
      ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_3365",
      ELEVENLABS_RESULT_POLL_MS: "60000",
      TELNYX_API_BASE: umgebung.attrappe.url,
      TELNYX_API_KEY: TELNYX_KEY,
      TELNYX_CONNECTION_ID: "conn_3365",
      TELNYX_ACCOUNT_SID: "acct_3365",
      SKIP_TWILIO_SIGNATURE_CHECK: "false",
      TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
      PUBLIC_URL,
    },
    seed: seedState(umgebung.mandanten.saat),
  });
  await umgebung.srv.uhr.anhalten();
});

beforeEach(() => {
  umgebung.mandant = umgebung.mandanten.naechster();
  umgebung.logBeginn = umgebung.srv.stdout.length;
});

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

const logDesFalls = () => umgebung.srv.stdout.slice(umgebung.logBeginn);

let anrufZaehler = 0;
const naechsteNummer = () => `${NUMMER_PRAEFIX}${String((anrufZaehler += EINMAL)).padStart(3, "0")}`;

const anrufStarten = (to = naechsteNummer()) =>
  abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json", ...umgebung.mandant.kopf },
    body: JSON.stringify({ to, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE) }),
  });
const anrufeImStore = async () => {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls;
};
const anrufIn = async (id) => (await anrufeImStore()).find((eintrag) => eintrag.id === id);
const abwarten = () => umgebung.srv.hintergrund.abwarten();
const wiedergaben = (callId) => aktionen(umgebung.attrappe, beinVon(callId), "playback_start");
const auflegungen = (callId) => aktionen(umgebung.attrappe, beinVon(callId), "hangup");
const abbrechen = (callId) => abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST", headers: umgebung.mandant.kopf });

let ereignisZaehler = 0;
function sendeEreignis({ callId, typ, bein, signatur = true }) {
  ereignisZaehler += EINMAL;
  const roh = JSON.stringify({ data: { id: `evt-${ereignisZaehler}`, event_type: typ, payload: { call_control_id: bein ?? beinVon(callId) } } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "telnyx-timestamp": zeit,
      "telnyx-signature-ed25519": signatur ? umgebung.signer.sign(zeit, roh) : "ungueltig",
    },
    body: roh,
  });
}

async function mitSpeicherfehler(srv, run) {
  for (const befehl of ANNAHME_SCHEITERT_SQL) await srv.sql(befehl);
  try {
    await run();
  } finally {
    for (const befehl of ANNAHME_WIEDER_SQL) await srv.sql(befehl);
  }
}

async function mitSteuerung(werte, run) {
  Object.assign(umgebung.attrappe.steuerung, werte);
  try {
    await run();
  } finally {
    for (const schluessel of Object.keys(werte)) delete umgebung.attrappe.steuerung[schluessel];
  }
}

async function neuerAnruf() {
  const antwort = await anrufStarten();
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `Der Anruf wurde nicht angenommen: ${text}`);
  return JSON.parse(text).callId;
}

async function meldeUndWarteAb(ereignis) {
  assert.equal((await sendeEreignis(ereignis)).status, HTTP_OK);
  await abwarten();
}

async function starteUndHebeAb() {
  const callId = await neuerAnruf();
  await meldeUndWarteAb({ callId, typ: "call.answered" });
  assert.equal(wiedergaben(callId).length, EINMAL, "die Ansage wird genau einmal abgespielt");
  return callId;
}

const audioPfad = (callId) => new URL(koerper(wiedergaben(callId)[0]).audio_url).pathname;
const audioStatus = async (callId) => (await abrufMitFrist(`${umgebung.srv.localUrl}${audioPfad(callId)}`)).status;

test("3365-C1: call.answered -> Antwort 200, genau ein playback_start mit der Vorspann-Adresse, Anruf als abgehoben vermerkt", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await neuerAnruf();
  assert.equal((await anrufIn(callId)).answeredAt ?? null, null);
  await meldeUndWarteAb({ callId, typ: "call.answered" });
  assert.equal(wiedergaben(callId).length, EINMAL);
  assert.match(koerper(wiedergaben(callId)[0]).audio_url, new RegExp(`^${PUBLIC_URL}/voice/tts/[A-Za-z0-9_-]{43}$`));
  assert.ok((await anrufIn(callId)).answeredAt, "das Abheben ist am Anruf gespeichert");
});

test("3365-C1: die 200 kommt an, solange playback_start beim Anbieter noch haengt, und fertig verarbeitet ist die Meldung erst nach dessen Antwort", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { promise: playbackWartet, resolve: freigeben } = Promise.withResolvers();
  await mitSteuerung({ playbackWartet }, async () => {
    const callId = await neuerAnruf();
    let fertig = false;
    let ende;
    try {
      assert.equal((await sendeEreignis({ callId, typ: "call.answered" })).status, HTTP_OK);
      await warteAuf(t, () => wiedergaben(callId).length === EINMAL);
      ende = abwarten().then(() => {
        fertig = true;
      });
      await anrufeImStore();
      assert.equal(fertig, false, "solange Telnyx nicht geantwortet hat, ist die Meldung nicht fertig verarbeitet");
    } finally {
      freigeben();
    }
    await ende;
    assert.ok((await anrufIn(callId)).answeredAt, "das Abheben ist am Anruf gespeichert");
  });
});

test("3365-C2: zweites call.answered mit neuer Ereigniskennung -> kein zweites playback_start", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await starteUndHebeAb();
  await meldeUndWarteAb({ callId, typ: "call.answered" });
  assert.equal(wiedergaben(callId).length, EINMAL);
  assert.equal(wahlen(umgebung.attrappe, callId).length, EINMAL);
});

test("3365-C3: Ereignis eines fremden Beins oder zu unbekanntem Anruf -> 200 ohne Telnyx-Aktion", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await neuerAnruf();
  const vorher = await anrufIn(callId);
  await meldeUndWarteAb({ callId, typ: "call.answered", bein: FREMDE_ID });
  await meldeUndWarteAb({ callId: UNBEKANNTER_ANRUF, typ: "call.answered" });
  assert.deepEqual(alleAktionen(umgebung.attrappe, callId), []);
  assert.deepEqual(await anrufIn(callId), vorher);
  assert.doesNotMatch(logDesFalls(), /\[error\]/);
});

test("3365-C3: event_type wie constructor oder toString -> 200 und keine Aktion", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await neuerAnruf();
  const vorher = await anrufIn(callId);
  for (const typ of ["constructor", "toString", "__proto__", "hasOwnProperty"]) await meldeUndWarteAb({ callId, typ });
  assert.deepEqual(alleAktionen(umgebung.attrappe, callId), []);
  assert.deepEqual(await anrufIn(callId), vorher);
});

test("3365-C4: ungueltige Signatur -> 403 ohne Aktion; gueltige Signatur -> 200 und playback_start", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await neuerAnruf();
  assert.equal((await sendeEreignis({ callId, typ: "call.answered", signatur: false })).status, HTTP_FORBIDDEN);
  await abwarten();
  assert.equal(wiedergaben(callId).length, 0);
  await meldeUndWarteAb({ callId, typ: "call.answered" });
  assert.equal(wiedergaben(callId).length, EINMAL);
});

test("3365-C5: Vorspann-Datei ist mehrfach abrufbar bis call.playback.ended, danach 404", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await starteUndHebeAb();
  const abruf = () => abrufMitFrist(`${umgebung.srv.localUrl}${audioPfad(callId)}`);
  const erster = await abruf();
  const zweiter = await abruf();
  assert.equal(erster.status, HTTP_OK);
  assert.equal(zweiter.status, HTTP_OK);
  assert.equal((await zweiter.arrayBuffer()).byteLength, AUDIO_BYTES);
  await meldeUndWarteAb({ callId, typ: "call.playback.ended" });
  assert.equal(await audioStatus(callId), HTTP_NOT_FOUND);
});

test("3365-C6: Angerufener legt nach dem Abheben auf -> completed und abgerechnet, Datei frei, kein Auflegen", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await starteUndHebeAb();
  await meldeUndWarteAb({ callId, typ: "call.hangup" });
  const { status, billedAt, failureReason } = await anrufIn(callId);
  assert.deepEqual({ status, abgerechnet: Boolean(billedAt), grund: failureReason ?? null }, { status: "completed", abgerechnet: true, grund: null });
  assert.equal(auflegungen(callId).length, 0);
  assert.equal(await audioStatus(callId), HTTP_NOT_FOUND);
});

test("3365-C6: Angerufener legt auf, bevor abgehoben wurde -> failed mit no-answer", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await neuerAnruf();
  await meldeUndWarteAb({ callId, typ: "call.hangup" });
  const { status, failureReason } = await anrufIn(callId);
  assert.deepEqual({ status, failureReason }, { status: "failed", failureReason: "no-answer" });
});

test("3365-C6: cancel_call vor dem Abheben, danach call.hangup -> Status cancelled ohne Fehlergrund", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await neuerAnruf();
  assert.equal((await abbrechen(callId)).status, HTTP_OK);
  await abwarten();
  const vorher = await anrufIn(callId);
  const befehle = alleAktionen(umgebung.attrappe, callId).length;
  await meldeUndWarteAb({ callId, typ: "call.hangup" });
  await meldeUndWarteAb({ callId, typ: "call.hangup" });
  const nachher = await anrufIn(callId);
  assert.equal(nachher.status, "cancelled");
  assert.ok(!nachher.failureReason);
  assert.deepEqual(nachher, vorher);
  assert.equal(alleAktionen(umgebung.attrappe, callId).length, befehle, "nach dem Auflegen geht kein Befehl mehr an Telnyx");
});

test("3365-C6: Abheben nach cancel_call -> keine Wiedergabe, der Anruf bleibt unveraendert", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await neuerAnruf();
  assert.equal((await abbrechen(callId)).status, HTTP_OK);
  await abwarten();
  const vorher = await anrufIn(callId);
  await meldeUndWarteAb({ callId, typ: "call.answered" });
  assert.equal(wiedergaben(callId).length, 0);
  assert.deepEqual(await anrufIn(callId), vorher);
});

test("3365-C6: cancel_call nach dem Abheben, dann call.hangup -> Status und Ende bleiben, die Datei ist frei", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await starteUndHebeAb();
  assert.equal((await abbrechen(callId)).status, HTTP_OK);
  await abwarten();
  const vorher = await anrufIn(callId);
  await meldeUndWarteAb({ callId, typ: "call.hangup" });
  const nachher = await anrufIn(callId);
  assert.equal(nachher.status, vorher.status);
  assert.equal(nachher.endedAt, vorher.endedAt);
  assert.equal(await audioStatus(callId), HTTP_NOT_FOUND);
});

for (const hangupFehler of [false, true])
  test(`3365-C6: scheitert die Wiedergabe${hangupFehler ? " und auch das Auflegen" : ""} -> das Bein wird genau einmal aufgelegt und der Anruf traegt den Grund`, { timeout: ZEITGRENZE_MS }, async () => {
    await mitSteuerung({ playbackFehler: true, hangupFehler }, async () => {
      const callId = await neuerAnruf();
      await meldeUndWarteAb({ callId, typ: "call.answered" });
      assert.equal(auflegungen(callId).length, EINMAL);
      assert.equal((await anrufIn(callId)).failureReason, "vorspann_nicht_abgespielt");
    });
  });

test("3365-C7: keine Geheimnisse in Anfragepfaden, Webhook-URLs und Log", { timeout: ZEITGRENZE_MS }, async () => {
  const { attrappe, srv } = umgebung;
  const callId = await starteUndHebeAb();
  const audioToken = audioPfad(callId).replace("/voice/tts/", "");
  const geheimnisse = [SIP_PASSWORT, TELNYX_KEY, EL_KEY, (await anrufIn(callId)).streamToken, EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN];
  const antworten = [await sendeEreignis({ callId, typ: "call.answered" }), await sendeEreignis({ callId, typ: "call.answered", signatur: false })];
  assert.deepEqual(antworten.map((antwort) => antwort.status), [HTTP_OK, HTTP_FORBIDDEN]);
  for (const antwort of antworten) {
    const text = await antwort.text();
    for (const geheimnis of [...geheimnisse, audioToken]) assert.ok(!text.includes(geheimnis), "Geheimnis in der Antwort");
  }
  for (const anfrage of attrappe.anfragen)
    for (const geheimnis of geheimnisse) assert.ok(!anfrage.path.includes(geheimnis), `Geheimnis im Pfad ${anfrage.path}`);
  for (const geheimnis of [...geheimnisse, audioToken]) assert.ok(!srv.stdout.includes(geheimnis), "Geheimnis im Log");
});

test("3487: scheitert die Wahl, entsteht keine abrufbare Vorspann-Datei und spaetere Ereignisse bewirken keine Wiedergabe", async () => {
  const { attrappe } = umgebung;
  const to = naechsteNummer();
  await mitSteuerung({ dialFehler: true }, async () => {
    const antwort = await anrufStarten(to);
    assert.notEqual(antwort.status, HTTP_OK);
  });
  const { id: callId } = (await anrufeImStore()).find((eintrag) => eintrag.to === to);
  assert.equal((await anrufIn(callId)).status, "failed");
  assert.equal((await sendeEreignis({ callId, typ: "call.answered", bein: beinVon(callId) })).status, HTTP_OK);
  await abwarten();
  assert.equal(aktionen(attrappe, beinVon(callId), "playback_start").length, 0);
  assert.ok(!umgebung.srv.stdout.includes(FEHLER_DETAIL), "Anbieter-Detail im Log");
});

test("3365-C3: Ereignistyp ohne Behandlung (call.cost) -> 200, keine Aktion und kein Fehler im Log", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await neuerAnruf();
  const vorher = await anrufIn(callId);
  await meldeUndWarteAb({ callId, typ: "call.cost" });
  assert.deepEqual(alleAktionen(umgebung.attrappe, callId), []);
  assert.deepEqual(await anrufIn(callId), vorher);
  assert.ok(!logDesFalls().includes(`[el-vorspann] ereignis fehlgeschlagen call=${callId}:`), logDesFalls());
});

test("3523: scheitert das Speichern beim Abheben -> das Bein wird genau einmal aufgelegt, keine Wiedergabe, der Server laeuft weiter", { timeout: ZEITGRENZE_MS }, async () => {
  const callId = await neuerAnruf();
  await mitSpeicherfehler(umgebung.srv, () => meldeUndWarteAb({ callId, typ: "call.answered" }));
  assert.equal(auflegungen(callId).length, EINMAL);
  assert.equal(wiedergaben(callId).length, 0);
  await starteUndHebeAb();
});

for (const hangupFehler of [false, true]) {
  test(`7219: scheitert beim Waehlen das Speichern der Kennung -> Bein genau einmal aufgelegt, Anruf failed${hangupFehler ? ", gescheitertes Auflegen steht im Log" : ""}`, { timeout: ZEITGRENZE_MS }, async () => {
    const { attrappe, srv } = umgebung;
    const to = naechsteNummer();
    for (const befehl of KENNUNG_SCHEITERT_SQL) await srv.sql(befehl);
    try {
      await mitSteuerung({ hangupFehler }, async () => {
        assert.equal((await anrufStarten(to)).status, HTTP_SERVER_FEHLER);
      });
    } finally {
      for (const befehl of KENNUNG_WIEDER_SQL) await srv.sql(befehl);
    }
    const { id: callId, status } = (await anrufeImStore()).find((eintrag) => eintrag.to === to);
    assert.equal(status, "failed");
    assert.equal(aktionen(attrappe, beinVon(callId), "hangup").length, EINMAL);
    assert.equal(srv.stdout.includes(`[place_call] Auflegen nach abgelehnter Kennung fehlgeschlagen call=${callId}:`), hangupFehler);
  });
}
