import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, begruessungszeile, mcpPost, readRpcMessage, seedCall, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

const HTTP_OK = 200;
const AUFTRAGGEBER = "Max Mustermann";
const VORNAME = "Max";
const EIGENE_NUMMER = "+491713920015";
const DRITTE_NUMMER = "+4915112347015";
const SPANISCHE_NUMMER = "+4915112347016";

const SATZ_EIGENE_NUMMER = "Ich rufe an wegen der neuesten Nachrichten.";
const SATZ_DRITTE = "Ich rufe an, um einen Termin für einen Herrenhaarschnitt am Samstagvormittag zu vereinbaren.";
const SATZ_SPANISCH = "Llamo para confirmar la cita del sábado.";

const VORSPANN_EIGENE_NUMMER = `Hey, hier ist Hermes, dein KI-Assistent. ${SATZ_EIGENE_NUMMER}`;
const VORSPANN_DRITTE =
  "Hallo, hier ist Hermes. Ich rufe an, um einen Termin für einen Herrenhaarschnitt am Samstagvormittag zu vereinbaren – ich bin der KI-Assistent von Max Mustermann, und ich fasse das Gespräch für Max zusammen.";
const VORSPANN_SPANISCH =
  "Hello, this is Hermes. Llamo para confirmar la cita del sábado – I am the AI assistant of Max Mustermann, and I will summarise this conversation for Max.";

const ALTE_AUFFORDERUNGEN = ["Bitte sprechen Sie.", "Please go ahead.", "Je vous écoute."];

const mandant = () => ({
  id: BOOTSTRAP_TENANT_ID,
  status: "active",
  ownerName: AUFTRAGGEBER,
  firstName: VORNAME,
  privateNumber: EIGENE_NUMMER,
});

function keineAufforderung(start) {
  const gesendet = JSON.stringify(start);
  for (const aufforderung of ALTE_AUFFORDERUNGEN) {
    assert.ok(!gesendet.includes(aufforderung), `nach dem Vorspann spricht der Agent keinen festen Starttext („${aufforderung}“)`);
  }
}

function leereErsteNachricht(start) {
  const { agent } = start.conversation_config_override;
  assert.ok(Object.hasOwn(agent, "first_message"), "nach dem Vorspann trägt der Init first_message ausdrücklich mit");
  assert.equal(agent.first_message, "", "nach dem gespielten Vorspann ist die erste Nachricht des Agenten leer");
}

describe("Init nach gespieltem Vorspann über place_call", () => {
  let srv;

  beforeEach(async () => {
    srv = await starteHermesAufPglite({
      env: {
        ELEVENLABS_OUTBOUND_ENABLED: "true",
        ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
        ELEVENLABS_OUTBOUND_VORSPANN: "true",
        ELEVENLABS_RESULT_POLL_MS: "60000",
        OWNER_SELF_CALL_ENABLED: "true",
        OWNER_SELF_CALL_TENANT_IDS: BOOTSTRAP_TENANT_ID,
      },
      seed: seedState({ tenants: [mandant()], profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } } }),
    });
  });

  afterEach(async () => {
    await srv.stop();
  });

  async function placeCall({ to, language, satz }) {
    const koerper = { to, objective: "Termin vereinbaren", language, opening_sentence: satz };
    const rpc = await readRpcMessage(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", koerper)));
    const callId = rpc.result?.structuredContent?.call_id;
    assert.ok(!rpc.error && rpc.result?.isError !== true && callId, `place_call nimmt den Satz an: ${JSON.stringify(rpc)}`);
    return callId;
  }

  test("eigene Nummer: first_message ist leer, eroeffnung_gesagt ist der gesprochene Vorspann, keine Aufforderung zum Sprechen", async () => {
    const callId = await placeCall({ to: EIGENE_NUMMER, language: "de", satz: SATZ_EIGENE_NUMMER });
    const start = await initInhaltAufPglite(srv, { callId });
    leereErsteNachricht(start);
    assert.equal(start.dynamic_variables.eroeffnung_gesagt, VORSPANN_EIGENE_NUMMER);
    keineAufforderung(start);
  });

  test("Dritte in gleicher Sprache: first_message ist leer, eroeffnung_gesagt ist der gesprochene Vorspann mit KI-Hinweis", async () => {
    const callId = await placeCall({ to: DRITTE_NUMMER, language: "de", satz: SATZ_DRITTE });
    const start = await initInhaltAufPglite(srv, { callId });
    leereErsteNachricht(start);
    assert.equal(start.dynamic_variables.eroeffnung_gesagt, VORSPANN_DRITTE);
    keineAufforderung(start);
  });

  test("Gesprächssprache es ohne Übersetzung der festen Sätze: first_message ist leer, der Anrufstart bricht nicht ab, eroeffnung_gesagt ist der Dritt-Satz mit KI-Hinweis", async () => {
    const callId = await placeCall({ to: SPANISCHE_NUMMER, language: "es", satz: SATZ_SPANISCH });
    const start = await initInhaltAufPglite(srv, { callId });
    leereErsteNachricht(start);
    assert.equal(start.conversation_config_override.agent.language, "es");
    assert.equal(start.dynamic_variables.eroeffnung_gesagt, VORSPANN_SPANISCH);
    keineAufforderung(start);
  });
});

const AGENT_ID = "agent_leere_erste_nachricht";
const ABSENDER = "+15005550006";
const ANGENOMMEN_UM = new Date("2026-01-01T10:00:00Z").toISOString();
const SATZ_MIT_FRAGE = "Haben Sie am Samstag einen Termin frei?";

const gesaeterAnruf = ({ id, bindung, language, satz }) =>
  seedCall({
    id,
    direction: "outbound",
    from: ABSENDER,
    to: DRITTE_NUMMER,
    goal: "Termin vereinbaren",
    language,
    answeredAt: ANGENOMMEN_UM,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    streamToken: bindung,
    ...begruessungszeile(satz),
  });

const ANRUF_DRITTE = gesaeterAnruf({ id: "call_leer_dritte", bindung: "5".padStart(32, "0"), language: "de", satz: SATZ_DRITTE });
const ANRUF_SPANISCH = gesaeterAnruf({ id: "call_leer_spanisch", bindung: "6".padStart(32, "0"), language: "es", satz: SATZ_SPANISCH });
const ANRUF_FRAGE_VOR_KI_SATZ = gesaeterAnruf({ id: "call_leer_frage", bindung: "7".padStart(32, "0"), language: "de", satz: SATZ_MIT_FRAGE });

describe("Init im Weg ohne Vorspann", () => {
  let srv;

  before(async () => {
    srv = await starteHermesAufPglite({
      env: elInboundInitSpawnEnv(AGENT_ID),
      seed: seedState({ tenants: [mandant()], calls: [ANRUF_DRITTE, ANRUF_SPANISCH, ANRUF_FRAGE_VOR_KI_SATZ] }),
    });
  });

  after(async () => {
    await srv.stop();
  });

  async function init(call) {
    const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
      body: JSON.stringify({
        agent_id: AGENT_ID,
        conversation_id: `conv_${call.id}`,
        called_number: ABSENDER,
        sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: call.streamToken },
      }),
    });
    return { status: antwort.status, text: await antwort.text() };
  }

  test("Dritte in gleicher Sprache: die erste Nachricht des Agenten ist Rahmen und Satz", async () => {
    const { status, text } = await init(ANRUF_DRITTE);
    assert.equal(status, HTTP_OK, `der Init startet den Anruf: ${text}`);
    const start = JSON.parse(text);
    assert.equal(start.dynamic_variables.eroeffnung, VORSPANN_DRITTE);
    assert.equal(start.dynamic_variables.eroeffnung_gesagt, VORSPANN_DRITTE);
  });

  test("Gesprächssprache es ohne Übersetzung der festen Sätze: die Eröffnung ist der Dritt-Satz mit KI-Hinweis, kein first_message", async () => {
    const { status, text } = await init(ANRUF_SPANISCH);
    assert.equal(status, HTTP_OK, `der Init startet den Anruf: ${text}`);
    const start = JSON.parse(text);
    assert.equal(start.conversation_config_override.agent.first_message, undefined, "bei Dritten gibt es kein first_message");
    assert.equal(start.dynamic_variables.eroeffnung, VORSPANN_SPANISCH);
    assert.equal(start.dynamic_variables.eroeffnung_gesagt, VORSPANN_SPANISCH);
  });

  test("Dritte, KI-Satz erst nach einer Frage: die Offenlegungsprüfung bricht den Anrufstart ab", async () => {
    const { status, text } = await init(ANRUF_FRAGE_VOR_KI_SATZ);
    assert.notEqual(status, HTTP_OK, `ohne KI-Satz vor der ersten Frage startet kein Anruf: ${text}`);
  });
});
