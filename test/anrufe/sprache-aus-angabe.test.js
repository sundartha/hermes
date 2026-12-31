import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it, test } from "node:test";

import { LOCALES } from "../../src/i18n/locales.ts";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  TELNYX_TEST_OWNER_NUMBER,
  TELNYX_TEST_PEER_NUMBER,
  makeTelnyxSigner,
  mcpPost,
  nowSeconds,
  readToolResult,
  seedState,
  toolCall,
} from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { CONV_ID } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { calleeVon, elVon, meldePfad, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";
import { ERSTER_ABRUF_NACH_MS } from "./welt-nach-auflegen.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";

const ABSENDER = "+4915110007873";
const ZIEL = "+43 1 5557873";
const AUFTRAG = "Ich möchte einen Tisch für Freitagabend reservieren.";
const KENNUNG = "7873";
const AGENT_ID = `agent_${KENNUNG}`;
const ANGABE_OESTERREICH = "de-AT";
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const ZEITGRENZE_MS = 120_000;
const ABFRAGE_TAKT_MS = "100";
const AUDIO_BYTES = 200_000;
const CONVERSATION_LAEUFT = Object.freeze({ conversation_id: CONV_ID, status: "in-progress", transcript: [], metadata: {} });
const ZUSAMMENFASSUNG = "Tisch am Freitag um 19 Uhr reserviert.";
const EIGENE_ZUSAMMENFASSUNG = "Hermes: Tisch für Freitag 19 Uhr ist reserviert.";
const GESPRAECH_FERTIG = Object.freeze({
  conversation_id: CONV_ID,
  status: "done",
  transcript: [{ role: "agent", message: "Grüß Gott, hier spricht ein KI-Assistent." }, { role: "user", message: "Freitag um sieben passt." }],
  analysis: { call_successful: "success", transcript_summary: ZUSAMMENFASSUNG },
  metadata: { call_duration_secs: 60, cost_fiat: 0.12, phone_call: { direction: "outbound", call_id: "sip_7873" } },
});
const UNGUELTIGE_SPRACHE = Object.freeze({
  error: "invalid_language",
  code: "invalid_language",
});

const seed = () =>
  seedState({
    settings: { allowSummaries: true },
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Sprach Kunde", kycLevel: "card" }],
    profiles: { [BOOTSTRAP_TENANT_ID]: { ...planProfileFor("business"), maxCallsPerHour: 100 } },
    numbers: [
      { id: "num_7873", e164: ABSENDER, tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx", status: "active", providerNumberId: null, providerAgentPhoneNumberId: "phnum_7873" },
    ],
  });

async function starteElAttrappe() {
  const el = { antwort: CONVERSATION_LAEUFT, setzeAntwort: (antwort) => (el.antwort = antwort) };
  const server = http.createServer((req, res) => {
    req.resume();
    if (req.url.startsWith("/v1/text-to-speech/")) {
      res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
      return res.end(Buffer.alloc(AUDIO_BYTES, 1));
    }
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(el.antwort));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  el.url = `http://127.0.0.1:${server.address().port}`;
  el.close = () => {
    server.closeAllConnections();
    return new Promise((fertig) => server.close(fertig));
  };
  return el;
}

async function mitGesamtweg(lauf) {
  const telnyx = await starteAttrappe();
  const el = await starteElAttrappe();
  const modell = await starteGelingendesZusammenfassungsModell(EIGENE_ZUSAMMENFASSUNG);
  const signer = makeTelnyxSigner();
  let srv;
  try {
    srv = await starteHermesAufTestdatenbank({
      env: {
        ...vorspannUmgebung({ attrappe: telnyx, signer, publicUrl: "https://agent.test", kennung: KENNUNG }),
        ANTHROPIC_BASE_URL: modell.url,
        ELEVENLABS_API_BASE: el.url,
        ELEVENLABS_RESULT_POLL_MS: ABFRAGE_TAKT_MS,
        FRISTEN_TAKT_MS: "40",
        ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      },
      seed: seed(),
    });
    await lauf({ srv, telnyx, el, signer });
  } finally {
    await srv?.stop();
    await el.close();
    await modell.close();
    await telnyx.close();
  }
}

let ereignisZaehler = 0;
function telnyxEreignis({ srv, signer, callId }, typ, { bein = calleeVon(callId), status } = {}) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  const roh = JSON.stringify({ data: { id: `evt-7873-${(ereignisZaehler += 1)}`, event_type: typ, payload } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}${meldePfad(callId, bein)}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signer.sign(zeit, roh) },
    body: roh,
  });
}

const aktionen = (telnyx, bein, aktion) => telnyx.anfragen.filter((anfrage) => anfrage.pfad === `/v2/calls/${bein}/actions/${aktion}`);
const gewaehlt = (telnyx, nachsilbe) => telnyx.waehlbefehle.filter((befehl) => befehl.endsWith(nachsilbe));

async function platziere(srv, language) {
  const antwort = await readToolResult(
    await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", { to: ZIEL, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG, "de"), language })),
  );
  assert.notEqual(antwort.isError, true, JSON.stringify(antwort));
  return antwort.structuredContent.call_id;
}

async function initAnfrage(srv, call) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify({
      agent_id: AGENT_ID,
      conversation_id: CONV_ID,
      called_number: call.from,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: call.streamToken },
    }),
  });
  return { status: antwort.status, json: await antwort.json() };
}

async function benachrichtigungstitel(srv, callId) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/state`);
  assert.equal(antwort.status, HTTP_OK);
  const { notifications } = await antwort.json();
  return notifications.filter((eintrag) => eintrag.callId === callId).map((eintrag) => eintrag.title);
}

test("place_call mit language de-AT: nach dem Gespraech traegt die Benachrichtigung in /api/state den deutschen Titel der Zusammenfassung", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGesamtweg(async ({ srv, telnyx, el, signer }) => {
    const callId = await platziere(srv, ANGABE_OESTERREICH);
    const anruf = async () => (await srv.leseSpeicher()).calls.find((eintrag) => eintrag.id === callId);
    const warteAuf = (bedingung) => srv.warteBis(t, bedingung);
    await warteAuf(() => gewaehlt(telnyx, callId).length === 1);

    assert.equal((await telnyxEreignis({ srv, signer, callId }, "call.answered")).status, HTTP_OK);
    await warteAuf(() => aktionen(telnyx, calleeVon(callId), "playback_start").length === 1);
    await warteAuf(() => gewaehlt(telnyx, "-el").length === 1);

    const init = await initAnfrage(srv, await anruf());
    assert.equal(init.status, HTTP_OK, JSON.stringify(init.json));
    await warteAuf(async () => (await anruf()).elevenlabsConversationId === CONV_ID);

    await telnyxEreignis({ srv, signer, callId }, "call.playback.ended", { status: "completed" });
    await telnyxEreignis({ srv, signer, callId }, "call.answered", { bein: elVon(callId) });
    await warteAuf(() => aktionen(telnyx, calleeVon(callId), "bridge").length === 1);

    el.setzeAntwort(GESPRAECH_FERTIG);
    await telnyxEreignis({ srv, signer, callId }, "call.hangup");
    await warteAuf(async () => Boolean((await anruf()).endedAt));
    await uhrVorstellen(srv, ERSTER_ABRUF_NACH_MS);
    await warteAuf(async () => (await srv.leseSpeicher()).notifications.some((eintrag) => eintrag.callId === callId));
    assert.equal((await anruf()).summary, EIGENE_ZUSAMMENFASSUNG, "fertig ist die eigene Zusammenfassung, nicht die Kurzfassung von ElevenLabs");
    assert.deepEqual(
      await benachrichtigungstitel(srv, callId),
      [LOCALES.de.postCall.summaryTitle],
      `ein Anruf mit ${ANGABE_OESTERREICH} meldet die Zusammenfassung mit dem deutschen Titel, nicht mit "${LOCALES.en.postCall.summaryTitle}"`,
    );
  });
});

async function startAnfrage(srv, language) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: TELNYX_TEST_PEER_NUMBER, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG, "de"), language }),
  });
}

describe("Start über POST /api/calls mit einer Sprachangabe", () => {
  let srv;
  before(async () => {
    srv = await starteHermesAufTestdatenbank({
      env: { ELEVENLABS_OUTBOUND_ENABLED: "true", ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true", ELEVENLABS_OUTBOUND_VORSPANN: "true" },
      ownerNumber: TELNYX_TEST_OWNER_NUMBER,
    });
  }, { timeout: ZEITGRENZE_MS });
  after(() => srv?.stop());

  it("Eine ungültige Sprache (de_AT!) wird mit 400 abgelehnt, und es entsteht kein Anruf", { timeout: ZEITGRENZE_MS }, async () => {
    const anrufe = async () => (await srv.leseSpeicher()).calls.map(({ id }) => id);
    const vorher = await anrufe();
    const abgelehnt = await startAnfrage(srv, "de_AT!");
    assert.equal(abgelehnt.status, HTTP_BAD_REQUEST);
    assert.deepEqual(await abgelehnt.json(), UNGUELTIGE_SPRACHE);
    assert.deepEqual(await anrufe(), vorher);
  });

  it("DE-AT wird angenommen und als de-at gespeichert", { timeout: ZEITGRENZE_MS }, async () => {
    const angenommen = await startAnfrage(srv, "DE-AT");
    const text = await angenommen.text();
    assert.equal(angenommen.status, HTTP_OK, text);
    const { callId } = JSON.parse(text);
    const gespeichert = (await srv.leseSpeicher()).calls.find((eintrag) => eintrag.id === callId);
    assert.equal(gespeichert?.language, "de-at");
  });
});
