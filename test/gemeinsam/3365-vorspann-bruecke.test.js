import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";

import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "./vorspann-fahrzeug.js";

const MANDANTEN_ANZAHL = 16;
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_SERVER_FEHLER = 500;
const NUMMER_PRAEFIX = "+4915112380";
const EINMAL = 1;
const AUDIO_BYTES = 200_000;
const APP_ID = "cc_app_3365_3a";
const PUBLIC_URL = "https://agent.test";
const FERTIG = "completed";
const TRANSKRIPT_SCHEITERT_SQL = [
  "CREATE OR REPLACE FUNCTION transkript_speichern_scheitert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'transkript speichern scheitert'; END $$",
  "CREATE TRIGGER transkript_speichern_scheitert BEFORE INSERT ON transcript_segment FOR EACH ROW EXECUTE FUNCTION transkript_speichern_scheitert()",
];
const TRANSKRIPT_WIEDER_SQL = ["DROP TRIGGER IF EXISTS transkript_speichern_scheitert ON transcript_segment", "DROP FUNCTION IF EXISTS transkript_speichern_scheitert()"];

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [umgebung.attrappe.ereignisse]);
const koerper = (anfrage) => JSON.parse(anfrage.roh);
const istEl = (anfrage) => koerper(anfrage).command_id.endsWith("-el");
const calleeVon = (callId) => `cc_callee_${callId}`;
const elVon = (callId) => `cc_el_${callId}`;
const aktionen = (attrappe, bein, aktion) => attrappe.anfragen.filter((anfrage) => anfrage.path === `/v2/calls/${bein}/actions/${aktion}`);
const bruecken = (attrappe, callId) => aktionen(attrappe, calleeVon(callId), "bridge");
const aufleger = (attrappe, callId) => [aktionen(attrappe, calleeVon(callId), "hangup").length, aktionen(attrappe, elVon(callId), "hangup").length];

function beantworte({ req, res }, anfrage, steuerung) {
  if (req.url.startsWith("/v1/text-to-speech/")) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  if ((steuerung.bridgeFehler && req.url.endsWith("/actions/bridge")) || (steuerung.wiedergabeFehler && req.url.endsWith("/actions/playback_start"))) {
    res.writeHead(HTTP_SERVER_FEHLER, { "content-type": "application/json" });
    return res.end(JSON.stringify({ errors: [{ code: "99", title: "Fehler" }] }));
  }
  if (steuerung.leitungBeendetBei && req.url.endsWith(`/actions/${steuerung.leitungBeendetBei}`)) {
    res.writeHead(HTTP_NICHT_VERARBEITBAR, { "content-type": "application/json" });
    return res.end(JSON.stringify({ errors: [{ code: "90018", title: "Call has already ended" }] }));
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  if (req.url === "/v2/calls") {
    const kennung = koerper(anfrage).command_id.replace(/^vorspann-/, "").replace(/-el$/, "");
    return res.end(JSON.stringify({ data: { call_control_id: istEl(anfrage) ? elVon(kennung) : calleeVon(kennung) } }));
  }
  res.end(JSON.stringify({ data: { sid: "v3:ob-3365-3a", result: "ok" } }));
}

async function starteAttrappe() {
  const anfragen = [];
  const ereignisse = new EventEmitter();
  const steuerung = {};
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      const anfrage = { method: req.method, path: req.url, roh };
      anfragen.push(anfrage);
      ereignisse.emit("aenderung");
      beantworte({ req, res }, anfrage, steuerung);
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
  umgebung.mandanten = vorspannMandanten({ kennung: "bruecke", anzahl: MANDANTEN_ANZAHL, angaben: { ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME } });
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv("agent_3365_h3a"),
    ...umgebung.mandanten.env,
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    TELNYX_CALL_CONTROL_APP_ID: APP_ID,
    ELEVENLABS_API_KEY: "test-key-3365",
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_3365_3a",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: "KEYtest-3365",
    TELNYX_CONNECTION_ID: "conn_3365",
    TELNYX_ACCOUNT_SID: "acct_3365",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL,
  };
  umgebung.srv = await starteHermesAufTestdatenbank({ env, seed: seedState(umgebung.mandanten.saat) });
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

let zaehler = 0;
const server = () => umgebung.srv;
const anrufIn = async (id) => (await server().leseSpeicher()).calls.find((eintrag) => eintrag.id === id);

async function fuehreAus(befehle) {
  for (const befehl of befehle) await server().sql(befehl);
}
const abbrechen = (callId) => abrufMitFrist(`${server().localUrl}/api/calls/${callId}/cancel`, { method: "POST", headers: umgebung.mandant.kopf });

async function mitSteuerung(werte, run) {
  Object.assign(umgebung.attrappe.steuerung, werte);
  try {
    await run();
  } finally {
    for (const schluessel of Object.keys(werte)) delete umgebung.attrappe.steuerung[schluessel];
  }
}

function sende(callId, typ, { bein = calleeVon(callId), status } = {}) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  const roh = JSON.stringify({ data: { id: `evt-3a-${(zaehler += EINMAL)}`, event_type: typ, payload } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}
const wiedergabeEnde = (callId, status, bein) => sende(callId, "call.playback.ended", { bein, status });
const elAngenommen = (callId) => sende(callId, "call.answered", { bein: elVon(callId) });

const elBeinGespeichert = (t, callId) => warteAuf(t, async () => (await anrufIn(callId)).elCallControlId === elVon(callId));

const anrufStarten = () =>
  abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json", ...umgebung.mandant.kopf },
    body: JSON.stringify({ to: `${NUMMER_PRAEFIX}${String((zaehler += EINMAL)).padStart(3, "0")}`, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
  });

async function neuerAnruf() {
  const antwort = await anrufStarten();
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `Der Anruf wurde nicht angenommen: ${text}`);
  return JSON.parse(text).callId;
}

async function hebeAb(t, callId) {
  assert.equal((await sende(callId, "call.answered")).status, HTTP_OK);
  await warteAuf(t, () => aktionen(umgebung.attrappe, calleeVon(callId), "playback_start").length === EINMAL);
  await elBeinGespeichert(t, callId);
}

async function angenommenerAnruf(t) {
  const callId = await neuerAnruf();
  await hebeAb(t, callId);
  return callId;
}

const elAngenommenGemeldet = (t, callId) => warteAuf(t, () => new RegExp(`el_angenommen ms_seit_abheben=\\d+ call=${callId}`).test(umgebung.srv.stdout));
const abgespielt = (t, callId) => warteAuf(t, () => umgebung.srv.stdout.includes(`[el-vorspann] offenlegung_abgespielt call=${callId}`));
const verarbeitet = () => abrufMitFrist(`${umgebung.srv.localUrl}/healthz`);
async function beendet(t, callId) {
  await sende(callId, "call.hangup");
  await warteAuf(t, async () => (await anrufIn(callId)).status !== "active");
}

const wartenAufBruecke = (t, callId) => warteAuf(t, () => bruecken(umgebung.attrappe, callId).length === EINMAL);

test("3365-K13: Wiedergabe fertig, dann EL angenommen -> genau eine Bruecke zum EL-Bein, bridgedAt gesetzt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await angenommenerAnruf(t);
  await wiedergabeEnde(callId, FERTIG);
  await abgespielt(t, callId);
  await verarbeitet();
  assert.equal(bruecken(umgebung.attrappe, callId).length, 0);
  await elAngenommen(callId);
  await wartenAufBruecke(t, callId);
  assert.deepEqual(koerper(bruecken(umgebung.attrappe, callId)[0]), { call_control_id: elVon(callId) });
  await warteAuf(t, async () => (await anrufIn(callId)).bridgedAt);
  assert.deepEqual(aufleger(umgebung.attrappe, callId), [0, 0]);
});

test("3365-K13: EL angenommen, dann Wiedergabe fertig -> genau eine Bruecke, Wiederholungen bruecken nicht erneut", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await angenommenerAnruf(t);
  await elAngenommen(callId);
  await elAngenommenGemeldet(t, callId);
  await verarbeitet();
  assert.equal(bruecken(umgebung.attrappe, callId).length, 0);
  await wiedergabeEnde(callId, FERTIG);
  await wartenAufBruecke(t, callId);
  await wiedergabeEnde(callId, FERTIG);
  await elAngenommen(callId);
  await beendet(t, callId);
  assert.equal(bruecken(umgebung.attrappe, callId).length, EINMAL);
});

test("3365-K13: Ereignisse mit fremder Kennung zaehlen nicht, keine Bruecke", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await angenommenerAnruf(t);
  await wiedergabeEnde(callId, FERTIG, "cc_fremd");
  await sende(callId, "call.answered", { bein: "cc_fremd" });
  await wiedergabeEnde(callId, FERTIG, elVon(callId));
  await beendet(t, callId);
  assert.equal(bruecken(umgebung.attrappe, callId).length, 0);
  assert.equal((await anrufIn(callId)).bridgedAt, null);
});

for (const [name, status, logStatus] of [
  ["anderer Status", "file_not_found", "file_not_found"],
  ["Status fehlt", undefined, "null"],
]) {
  test(`3365-K14: Wiedergabe-Ende mit ${name} -> keine Bruecke, beide Beine aufgelegt, auch nicht nach EL angenommen`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const callId = await angenommenerAnruf(t);
    await wiedergabeEnde(callId, status);
    await warteAuf(t, () => aufleger(umgebung.attrappe, callId).join() === "1,1");
    await elAngenommen(callId);
    await elAngenommenGemeldet(t, callId);
    await verarbeitet();
    assert.equal(bruecken(umgebung.attrappe, callId).length, 0);
    assert.ok(umgebung.srv.stdout.includes(`[el-vorspann] wiedergabe fehlgeschlagen call=${callId}: Status ${logStatus}`));
    assert.ok(umgebung.srv.stdout.includes(`[el-vorspann] rueckfall grund=vorspann_nicht_abgespielt call=${callId}`));
  });
}

test("3365-K14: HTTP-Fehler bei playback_start -> keine Bruecke, beide Beine aufgelegt, Logzeile vorspann_nicht_abgespielt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await neuerAnruf();
  await mitSteuerung({ wiedergabeFehler: true }, async () => {
    await sende(callId, "call.answered");
    await warteAuf(t, () => aufleger(umgebung.attrappe, callId).join() === "1,1");
  });
  assert.ok(logDesFalls().includes("dialCallControl ok"), "das EL-Bein wurde gewaehlt");
  await elAngenommen(callId);
  await elAngenommenGemeldet(t, callId);
  await verarbeitet();
  assert.equal(bruecken(umgebung.attrappe, callId).length, 0);
  assert.ok(umgebung.srv.stdout.includes(`[el-vorspann] rueckfall grund=vorspann_nicht_abgespielt call=${callId}`));
});

test("3365-K14: Bruecke scheitert -> beide Beine aufgelegt, kein bridgedAt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await angenommenerAnruf(t);
  await mitSteuerung({ bridgeFehler: true }, async () => {
    await wiedergabeEnde(callId, FERTIG);
    await elAngenommen(callId);
    await warteAuf(t, () => aufleger(umgebung.attrappe, callId).join() === "1,1");
  });
  assert.equal((await anrufIn(callId)).bridgedAt, null);
  assert.ok(umgebung.srv.stdout.includes(`[el-vorspann] bruecke fehlgeschlagen call=${callId}:`));
});

test("8783: lehnt Telnyx das Verbinden ab, weil die Leitung schon beendet ist (90018) -> der Fehler steht im Log, beide Beine aufgelegt, kein bridgedAt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await angenommenerAnruf(t);
  await mitSteuerung({ leitungBeendetBei: "bridge" }, async () => {
    await wiedergabeEnde(callId, FERTIG);
    await elAngenommen(callId);
    await warteAuf(t, () => aufleger(umgebung.attrappe, callId).join() === "1,1");
  });
  assert.equal((await anrufIn(callId)).bridgedAt, null);
  assert.ok(umgebung.srv.stdout.includes(`[el-vorspann] bruecke fehlgeschlagen call=${callId}:`));
});

test("8783: lehnt Telnyx die Wiedergabe ab, weil die Leitung schon beendet ist (90018) -> die Offenlegung gilt als nicht abgespielt, beide Beine aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await neuerAnruf();
  await mitSteuerung({ leitungBeendetBei: "playback_start" }, async () => {
    await hebeAb(t, callId);
    await warteAuf(t, () => aufleger(umgebung.attrappe, callId).join() === "1,1");
  });
  assert.ok(umgebung.srv.stdout.includes(`[el-vorspann] abheben fehlgeschlagen call=${callId}:`), "der abgelehnte Start der Wiedergabe steht im Log");
  assert.ok(umgebung.srv.stdout.includes(`[el-vorspann] rueckfall grund=vorspann_nicht_abgespielt call=${callId}`));
  assert.equal(bruecken(umgebung.attrappe, callId).length, 0);
});

const EREIGNISSE_BIS_NACH_ABBRUCH = 3;

test("3365-K13: nach cancel_call wird nicht mehr gebrueckt, und jede Leitung, die sich noch meldet, wird aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await angenommenerAnruf(t);
  assert.equal((await abbrechen(callId)).status, HTTP_OK);
  await warteAuf(t, () => aufleger(umgebung.attrappe, callId).join() === "1,1");
  await wiedergabeEnde(callId, FERTIG);
  await elAngenommen(callId);
  const { srv } = umgebung;
  await warteAuf(t, () => srv.stdout.split(`[vorspann] verarbeitet {"callId":"${callId}"`).length - 1 === EREIGNISSE_BIS_NACH_ABBRUCH);
  assert.deepEqual(aufleger(umgebung.attrappe, callId), [2, 2]);
  assert.equal(bruecken(umgebung.attrappe, callId).length, 0);
});

async function gebrueckterAnruf(t) {
  const callId = await angenommenerAnruf(t);
  await wiedergabeEnde(callId, FERTIG);
  await elAngenommen(callId);
  await wartenAufBruecke(t, callId);
  return callId;
}

test("3365-K19: nach der Bruecke legt der Angerufene auf -> EL-Bein aufgelegt, Anruf completed und abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await gebrueckterAnruf(t);
  await sende(callId, "call.hangup");
  await warteAuf(t, () => aufleger(umgebung.attrappe, callId).join() === "0,1");
  await warteAuf(t, async () => {
    const anruf = await anrufIn(callId);
    return anruf.status === "completed" && anruf.billedAt;
  });
  assert.ok(!(await anrufIn(callId)).failureReason);
});

test("3365-K19: nach der Bruecke legt das EL-Bein auf -> Angerufener aufgelegt, Anruf completed und abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await gebrueckterAnruf(t);
  await sende(callId, "call.hangup", { bein: elVon(callId) });
  await warteAuf(t, () => aufleger(umgebung.attrappe, callId).join() === "1,0");
  await warteAuf(t, async () => {
    const anruf = await anrufIn(callId);
    return anruf.status === "completed" && anruf.billedAt;
  });
  assert.ok(!(await anrufIn(callId)).failureReason);
  await sende(callId, "call.hangup");
  await verarbeitet();
  assert.deepEqual(aufleger(umgebung.attrappe, callId), [1, 0]);
});

test("3523: scheitert der Vermerk des Transkripts nach vollstaendiger Wiedergabe -> beide Beine aufgelegt, keine Bruecke, Fehler im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await angenommenerAnruf(t);
  await elAngenommen(callId);
  await fuehreAus(TRANSKRIPT_SCHEITERT_SQL);
  try {
    await wiedergabeEnde(callId, FERTIG);
    await warteAuf(t, () => aufleger(umgebung.attrappe, callId).join() === "1,1");
    await warteAuf(t, () => umgebung.srv.stdout.includes(`[el-vorspann] transkript fehlgeschlagen call=${callId}:`));
  } finally {
    await fuehreAus(TRANSKRIPT_WIEDER_SQL);
  }
  assert.equal(bruecken(umgebung.attrappe, callId).length, 0);
});
