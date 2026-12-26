import { after, before, beforeEach, describe, test } from "node:test";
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
import { starteHermesAufPglite } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { serverUhrUmgebung, serverUhrVersatzMs, stelleServerUhrVor } from "../helpers/server-uhr.mjs";
import { pruefeUhrVorAnrufstart, vorspannMandanten } from "./vorspann-fahrzeug.js";

const MANDANTEN_ANZAHL = 4;
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const UHR_SCHRITT_MS = 30_000;
const MS_PRO_SEKUNDE = 1_000;
const WIEDERGABE_FRIST_MS = UHR_SCHRITT_MS;
const EL_FRIST_MS = 2 * UHR_SCHRITT_MS;
const EL_FRIST_SCHRITTE = 2;
const STANDARD_WIEDERGABE_FRIST_MS = 20_000;
const STANDARD_EL_FRIST_MS = 30_000;
const EINMAL = 1;
const EREIGNISSE_BIS_ZUR_SPAETEN_ANNAHME = 3;
const NIE = 0;
const TARIF_CENTS = 7;
const NUMMER_PRAEFIX = "+4915112395";
const AUDIO_BYTES = 200_000;


const TAKT_MS = 200;
const TAKT_MELDUNG = "[test-takt] lauf=";
const TAKT_VORLADEN = [
  "const echt = globalThis.setInterval;",
  "let laeufe = 0;",
  "globalThis.setInterval = (funktion, ms, ...rest) => {",
  `  if (ms !== ${TAKT_MS}) return echt(funktion, ms, ...rest);`,
  "  return echt((...args) => {",
  "    const ergebnis = funktion(...args);",
  `    setImmediate(() => { laeufe += 1; console.log("${TAKT_MELDUNG}" + laeufe); });`,
  "    return ergebnis;",
  "  }, ms, ...rest);",
  "};",
].join("\n");
const uhrUndTaktUmgebung = () => {
  const uhr = serverUhrUmgebung(UHR_SCHRITT_MS, { nurDateNow: true });
  return {
    ...uhr,
    NODE_OPTIONS: `${uhr.NODE_OPTIONS} --import=data:text/javascript,${encodeURIComponent(TAKT_VORLADEN)}`,
  };
};

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [umgebung.attrappe.ereignisse]);
const wiedergabeFristAblaufen = () => stelleServerUhrVor(umgebung.srv);
const elFristAblaufen = async () => {
  for (let schritt = 0; schritt < EL_FRIST_SCHRITTE; schritt += 1) {
    await stelleServerUhrVor(umgebung.srv);
  }
};
const koerper = (anfrage) => JSON.parse(anfrage.roh);
const istEl = (anfrage) => koerper(anfrage).command_id.endsWith("-el");
const calleeVon = (callId) => `cc_callee_${callId}`;
const elVon = (callId) => `cc_el_${callId}`;
const aktionen = (attrappe, bein, aktion) =>
  attrappe.anfragen.filter((anfrage) => anfrage.path === `/v2/calls/${bein}/actions/${aktion}`);
const aufleger = (attrappe, callId) => [
  aktionen(attrappe, calleeVon(callId), "hangup").length,
  aktionen(attrappe, elVon(callId), "hangup").length,
];
const bruecken = (attrappe, callId) => aktionen(attrappe, calleeVon(callId), "bridge").length;
const vorkommen = (text, teil) => text.split(teil).length - EINMAL;

function beantworte({ req, res }, anfrage) {
  if (req.url.startsWith("/v1/text-to-speech/")) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  if (req.url === "/v2/calls") {
    const kennung = koerper(anfrage)
      .command_id.replace(/^vorspann-/, "")
      .replace(/-el$/, "");
    return res.end(
      JSON.stringify({
        data: { call_control_id: istEl(anfrage) ? elVon(kennung) : calleeVon(kennung) },
      }),
    );
  }
  res.end(JSON.stringify({ data: { sid: "v3:ob-3365-fristen", result: "ok" } }));
}

async function starteAttrappe() {
  const anfragen = [];
  const ereignisse = new EventEmitter();
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      const anfrage = { method: req.method, path: req.url, roh };
      anfragen.push(anfrage);
      ereignisse.emit("aenderung");
      beantworte({ req, res }, anfrage);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    anfragen,
    ereignisse,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const umgebung = { nummer: 0 };

async function starteHermes() {
  umgebung.mandanten = vorspannMandanten({ kennung: "elfrist", anzahl: MANDANTEN_ANZAHL, angaben: { ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME } });
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv("agent_3365_fristen"),
    ...EL_INBOUND_ACCESS_BOOT_ENV,
    ...umgebung.mandanten.env,
    ...uhrUndTaktUmgebung(),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_3365_fristen",
    ELEVENLABS_API_KEY: "test-key-3365",
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_3365_fristen",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: "KEYtest-3365",
    TELNYX_CONNECTION_ID: "conn_3365",
    TELNYX_ACCOUNT_SID: "acct_3365",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
    VOICE_TARIFF_DOMESTIC_CENTS: String(TARIF_CENTS),
    VOICE_TARIFF_DEFAULT_CENTS: String(TARIF_CENTS),
    VORSPANN_WIEDERGABE_FRIST_MS: String(WIEDERGABE_FRIST_MS),
    EL_BRIDGE_START_DEADLINE_MS: String(EL_FRIST_MS),
    FRISTEN_TAKT_MS: "200",
  };
  umgebung.srv = await starteHermesAufPglite({ env, seed: seedState(umgebung.mandanten.saat) });
}

async function stoppeHermes() {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
}

const anrufIn = async (id) => {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.find((eintrag) => eintrag.id === id);
};
const rueckfallLog = (grund, callId) => `[el-vorspann] rueckfall grund=${grund} call=${callId}`;
const abgerechnet = async (callId) => Boolean((await anrufIn(callId)).billedAt);


function sende(callId, typ, { bein = calleeVon(callId), status = "completed" } = {}) {
  umgebung.nummer += EINMAL;
  const roh = JSON.stringify({
    data: {
      id: `evt-fristen-${umgebung.nummer}`,
      event_type: typ,
      payload: { call_control_id: bein, status },
    },
  });
  const zeit = String(nowSeconds() + serverUhrVersatzMs(umgebung.srv) / MS_PRO_SEKUNDE);
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "telnyx-timestamp": zeit,
      "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh),
    },
    body: roh,
  });
}

const elBeinGespeichert = (t, callId) =>
  warteAuf(t, async () => (await anrufIn(callId)).elCallControlId === elVon(callId));

async function abgehobenerAnruf(t) {
  pruefeUhrVorAnrufstart(umgebung.srv);
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json", ...umgebung.mandant.kopf },
    body: JSON.stringify({
      to: `${NUMMER_PRAEFIX}${String((umgebung.nummer += EINMAL)).padStart(3, "0")}`,
      objective: "Termin am Donnerstag vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
    }),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `Der Anruf wurde nicht angenommen: ${text}`);
  const { callId } = JSON.parse(text);
  assert.equal((await sende(callId, "call.answered")).status, HTTP_OK);
  const { attrappe } = umgebung;
  await warteAuf(t, () =>
    attrappe.anfragen.some(
      (anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId),
    ),
  );
  await warteAuf(t, () => aktionen(attrappe, calleeVon(callId), "playback_start").length === EINMAL);
  await elBeinGespeichert(t, callId);
  return callId;
}

async function nachElFrist(t) {
  const callId = await abgehobenerAnruf(t);
  await sende(callId, "call.playback.ended");
  await elFristAblaufen();
  await warteAuf(t, async () => (await anrufIn(callId)).failureReason === "el_frist");
}

async function nachWiedergabeFrist(t) {
  const callId = await abgehobenerAnruf(t);
  await wiedergabeFristAblaufen();
  await warteAuf(t, () => gleich(umgebung.attrappe, callId, [EINMAL, EINMAL]));
}

const ereignisseVerarbeitet = (t, callId, anzahl) =>
  warteAuf(t, () => vorkommen(umgebung.srv.stdout, `[vorspann] verarbeitet {"callId":"${callId}"`) === anzahl);

const gleich = (attrappe, callId, soll) => aufleger(attrappe, callId).join() === soll.join();

describe("Fristen am laufenden Hermes", () => {
  before(starteHermes);
  beforeEach(() => {
    umgebung.mandant = umgebung.mandanten.naechster();
  });
  after(stoppeHermes);

  test("3365-F11c: nach der EL-Frist bleibt el_frist der Grund und der Anruf failed", { timeout: ZEITGRENZE_MS }, async (t) => {
    const callId = await abgehobenerAnruf(t);
    await sende(callId, "call.playback.ended");
    await elFristAblaufen();
    await warteAuf(t, async () => (await anrufIn(callId)).failureReason === "el_frist");
    await sende(callId, "call.hangup");
    await warteAuf(t, () => abgerechnet(callId));
    assert.equal((await anrufIn(callId)).status, "failed");
    assert.equal((await anrufIn(callId)).failureReason, "el_frist");
  });

  test("3365-F5: EL-Annahme vor der EL-Frist fuehrt zur Bruecke, nach der Frist passiert nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
    const { attrappe } = umgebung;
    const callId = await abgehobenerAnruf(t);
    await sende(callId, "call.answered", { bein: elVon(callId) });
    await sende(callId, "call.playback.ended");
    await warteAuf(t, () => bruecken(attrappe, callId) === EINMAL);
    await nachElFrist(t);
    assert.deepEqual(aufleger(attrappe, callId), [NIE, NIE]);
    assert.notEqual((await anrufIn(callId)).failureReason, "el_frist");
  });

  test("3365-F6: ohne EL-Annahme wird el_frist vermerkt und es werden beide Beine aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
    const { attrappe, srv } = umgebung;
    const callId = await abgehobenerAnruf(t);
    await sende(callId, "call.playback.ended");
    await nachWiedergabeFrist(t);
    assert.deepEqual(aufleger(attrappe, callId), [NIE, NIE]);
    await stelleServerUhrVor(umgebung.srv);
    await warteAuf(t, () => gleich(attrappe, callId, [EINMAL, EINMAL]));
    assert.equal((await anrufIn(callId)).failureReason, "el_frist");
    assert.equal(vorkommen(srv.stdout, rueckfallLog("el_frist", callId)), EINMAL);
    assert.equal(bruecken(attrappe, callId), NIE);
  });

  test("3365-F6a: spaete EL-Annahme nach der EL-Frist ergibt keine Bruecke, auch wenn der Satz abgespielt ist", { timeout: ZEITGRENZE_MS }, async (t) => {
    const { attrappe } = umgebung;
    const callId = await abgehobenerAnruf(t);
    await sende(callId, "call.playback.ended");
    await elFristAblaufen();
    await warteAuf(t, () => gleich(attrappe, callId, [EINMAL, EINMAL]));
    await sende(callId, "call.answered", { bein: elVon(callId) });
    await ereignisseVerarbeitet(t, callId, EREIGNISSE_BIS_ZUR_SPAETEN_ANNAHME);
    assert.equal(bruecken(attrappe, callId), NIE);
  });
});

test("3365-F8: ohne gesetzte Variablen gelten 20000 ms und 30000 ms", async () => {
  const { config } = await import("../../src/config.ts");
  assert.equal(
    config.voice.elevenLabsOutbound.vorspannWiedergabeFristMs,
    STANDARD_WIEDERGABE_FRIST_MS,
  );
  assert.equal(config.voice.elevenLabsOutbound.bridgeStartDeadlineMs, STANDARD_EL_FRIST_MS);
});

const FRIST_ZU_KLEIN = "99";

const befund = (fresh) => ({
  meldungen: fresh.configFatalErrors(),
  aussen: fresh.config.voice.elevenLabsOutbound,
});

test("3365-F8b: eine zu kleine EL-Frist nennt ihren Namen im Fatal-Befund und fällt auf 30000 ms zurück", async () => {
  process.env.EL_BRIDGE_START_DEADLINE_MS = FRIST_ZU_KLEIN;
  try {
    const { meldungen, aussen } = befund(await import("../../src/config.ts?3365-f8b"));
    assert.ok(
      meldungen.includes("EL_BRIDGE_START_DEADLINE_MS=99 unterschreitet das Minimum 100."),
      meldungen.join("|"),
    );
    assert.equal(aussen.bridgeStartDeadlineMs, STANDARD_EL_FRIST_MS);
  } finally {
    delete process.env.EL_BRIDGE_START_DEADLINE_MS;
  }
});

test("3365-F8c: eine zu kleine Wiedergabe-Frist nennt ihren Namen im Fatal-Befund und fällt auf 20000 ms zurück", async () => {
  process.env.VORSPANN_WIEDERGABE_FRIST_MS = FRIST_ZU_KLEIN;
  try {
    const { meldungen, aussen } = befund(await import("../../src/config.ts?3365-f8c"));
    assert.ok(
      meldungen.includes("VORSPANN_WIEDERGABE_FRIST_MS=99 unterschreitet das Minimum 100."),
      meldungen.join("|"),
    );
    assert.equal(aussen.vorspannWiedergabeFristMs, STANDARD_WIEDERGABE_FRIST_MS);
  } finally {
    delete process.env.VORSPANN_WIEDERGABE_FRIST_MS;
  }
});
