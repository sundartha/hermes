import { test } from "node:test";
import assert from "node:assert/strict";
import { WEBSOCKET_BEISPIEL_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { postTelnyxIncoming, seedWithTelnyxNumber, seedState, seedCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_SWITCHING_PROTOCOLS = 101;
const REARM_ABGELAUFEN_MS = 10_000_000;
const FRISTEN_TAKT_MS = 40;
const REARM_MAX_DURATION_S = 180;
const ZEITGRENZE_MS = 120_000;
const ALTER_OPENAI_SCHLUESSEL = "sk-alt-nie-gelesen";

const ALTE_REALTIME_SCHALTER_AN = Object.freeze({
  VOICE_ENGINE: "realtime",
  OPENAI_API_KEY: ALTER_OPENAI_SCHLUESSEL,
  REALTIME_MODEL: "irgendwas-ohne-preis",
  REALTIME_VOICE: "shimmer",
});

function normalizeTexml(xml) {
  return xml
    .replaceAll(/callId=call_[a-zA-Z0-9_]+/g, "callId=call_X")
    .replaceAll(/turnToken=[a-f0-9]+/g, "turnToken=X")
    .replaceAll(/X-Hermes-Call-Binding=[a-f0-9]+/g, "X-Hermes-Call-Binding=X");
}

function requestWebSocketUpgrade(srv, pfad) {
  return new Promise((resolve, reject) => {
    const req = anfrageMitFrist({
      host: "localhost",
      port: srv.port,
      path: pfad,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": WEBSOCKET_BEISPIEL_SCHLUESSEL,
      },
    });
    req.on("upgrade", (res) => {
      resolve({ upgraded: true, status: res.statusCode });
      req.destroy();
    });
    req.on("response", (res) => {
      resolve({ upgraded: false, status: res.statusCode });
      res.resume();
    });
    req.on("error", reject);
    req.end();
  });
}

test("IE6-S2-1: Boot mit alten Realtime-Schaltern laeuft sauber (wirkungslos, nicht abgelehnt)", async () => {
  const srv = await starteHermesAufPglite({ env: ALTE_REALTIME_SCHALTER_AN });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, HTTP_OK);
    assert.doesNotMatch(srv.stdout, /Start abgebrochen/);
    assert.doesNotMatch(srv.stdout, /openai_realtime|realtime_carrier_uncollected|realtime_no_midcall_budget/);
    assert.doesNotMatch(srv.stdout, /OPENAI_API_KEY fehlt/);
    assert.match(srv.stdout, /Voice-Engine:\s+budget/);
    assert.doesNotMatch(srv.stdout, new RegExp(ALTER_OPENAI_SCHLUESSEL));
  } finally {
    await srv.stop();
  }
});

test("IE6-S2-2: Inbound bei gesetzten Alt-Schaltern bleibt byte-identisch zu einem Server ohne sie", async () => {
  const srvAlt = await starteHermesAufPglite({ env: ALTE_REALTIME_SCHALTER_AN, seed: seedWithTelnyxNumber() });
  const srvClean = await starteHermesAufPglite({ seed: seedWithTelnyxNumber() });
  try {
    const resAlt = await postTelnyxIncoming(srvAlt, { callSid: "v3:ie6s2" });
    const resClean = await postTelnyxIncoming(srvClean, { callSid: "v3:ie6s2" });
    const xmlAlt = await resAlt.text();
    const xmlClean = await resClean.text();
    assert.equal(normalizeTexml(xmlAlt), normalizeTexml(xmlClean), "TeXML byte-identisch nach Normalisierung");
    assert.doesNotMatch(xmlAlt, /<Connect/);
    assert.doesNotMatch(xmlAlt, /<Stream/);
    assert.doesNotMatch(xmlAlt, /stream_token/);
    assert.match(xmlAlt, /<Dial[^>]*><Sip /);

    const callAlt = (await srvAlt.leseSpeicher()).calls.find((eintrag) => eintrag.twilioSid === "v3:ie6s2");
    assert.equal(callAlt.costProfile, "telnyx_inbound_el_convai");
  } finally {
    await srvAlt.stop();
    await srvClean.stop();
  }
});

test("IE6-S2-4: kein WebSocket-Upgrade auf /media/telnyx", async () => {
  const srv = await starteHermesAufPglite({ env: ALTE_REALTIME_SCHALTER_AN });
  try {
    const { upgraded, status } = await requestWebSocketUpgrade(srv, "/media/telnyx");
    assert.equal(upgraded, false);
    assert.notEqual(status, HTTP_SWITCHING_PROTOCOLS);
  } finally {
    await srv.stop();
  }
});

test("IE6-S2-5: Fristen-Lauf ohne Realtime-Sonderfall", { timeout: ZEITGRENZE_MS }, async (t) => {
  const answeredAt = new Date(Date.now() - REARM_ABGELAUFEN_MS).toISOString();
  const srv = await starteHermesAufPglite({
    env: { ...ALTE_REALTIME_SCHALTER_AN, FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS) },
    seed: seedState({
      calls: [
        seedCall({
          id: "call_ie6s2_rearm",
          direction: "outbound",
          status: "active",
          answeredAt,
          endedAt: null,
          maxDurationS: REARM_MAX_DURATION_S,
        }),
      ],
    }),
  });
  try {
    const stand = await srv.warteBis(t, async () => {
      const state = await srv.leseSpeicher();
      return state.calls.find((eintrag) => eintrag.id === "call_ie6s2_rearm")?.status === "failed" && state;
    });
    assert.equal(stand.calls.find((eintrag) => eintrag.id === "call_ie6s2_rearm").failureReason, "max-duration-cap");
  } finally {
    await srv.stop();
  }
});

test("IE6-S2-6: Render fail-closed - unbekannte Direktive (stream) wirft, kein STREAM mehr im Enum", async () => {
  const { renderDirectives } = await import("../../src/telephony/adapters/telnyx/render.ts");
  const direktiven = await import("../../src/telephony/directives.ts");
  assert.throws(
    () => renderDirectives([{ kind: "stream", url: "wss://x", params: [] }]),
    /unbekannte Direktive: stream/,
  );
  assert.deepEqual(Object.keys(direktiven.DIRECTIVE), ["SAY", "GATHER", "HANGUP", "REDIRECT", "DIAL_SIP"]);
  assert.ok(!("stream" in direktiven));
});

test("IE6-S2-7: Altzeile telnyx_inbound_realtime bleibt unaufgeloest (fail-closed)", async () => {
  const {
    istBekanntesKostenprofil,
    kostenprofilFuerAnruf,
    pflichttypenFuerProfil,
    PFLICHTTYPEN_UNGEMESSEN,
    KOSTENART,
    KOSTENARTEN,
  } = await import("../../src/billing/kostenarten.ts");
  const { sweepTraegerFuerProfil } = await import("../../src/billing/sweep-kostenbeleg.ts");
  const { LATENT_COST_PATH_FINDING } = await import("../../src/boot-guard.ts");

  const ALTES_PROFIL = "telnyx_inbound_realtime";
  assert.equal(istBekanntesKostenprofil(ALTES_PROFIL), false);
  assert.equal(kostenprofilFuerAnruf({ costProfile: ALTES_PROFIL }), ALTES_PROFIL);
  assert.equal(pflichttypenFuerProfil(ALTES_PROFIL, []), PFLICHTTYPEN_UNGEMESSEN);
  assert.equal(sweepTraegerFuerProfil(ALTES_PROFIL), null);

  assert.ok(!Object.values(KOSTENART).includes("openai_realtime"));
  assert.ok(!Object.hasOwn(KOSTENARTEN, "openai_realtime"));
  assert.deepEqual(Object.keys(LATENT_COST_PATH_FINDING), ["PLAY_TTS_UNPRICED", "EL_INBOUND_CARRIER_UNCOLLECTED"]);
});

test("IE6-S2-8: Config/Registry kennen die Realtime-Felder nicht mehr", async () => {
  const { config, VOICE_ENGINE, CONFIG_NAMESPACES } = await import("../../src/config.ts");
  assert.ok(!CONFIG_NAMESPACES.voice.includes("openaiApiKey"));
  assert.ok(!CONFIG_NAMESPACES.voice.includes("realtimeModel"));
  assert.ok(!CONFIG_NAMESPACES.voice.includes("realtimeVoice"));
  assert.throws(() => config.voice.openaiApiKey, TypeError);
  assert.deepEqual(Object.values(VOICE_ENGINE), ["budget"]);
  assert.equal(config.voice.voiceEngine, "budget");
  const registry = await import("../../src/telephony/registry.ts");
  assert.ok(!("mediaTransport" in registry));
});
