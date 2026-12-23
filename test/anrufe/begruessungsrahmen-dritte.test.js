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
const EIGENE_NUMMER = "+491713920012";
const DRITTE_NUMMERN = Object.freeze({ de: "+4915112347001", en: "+4915112347002", fr: "+4915112347003" });

const RAHMEN_DRITTE = Object.freeze({
  de: {
    satz: "Ich rufe an, um einen Termin für einen Herrenhaarschnitt am Samstagvormittag zu vereinbaren.",
    vorspann:
      "Hallo, hier ist Hermes. Ich rufe an, um einen Termin für einen Herrenhaarschnitt am Samstagvormittag zu vereinbaren – ich bin der KI-Assistent von Max Mustermann, und ich fasse das Gespräch für Max zusammen.",
  },
  en: {
    satz: "I am calling to book a men's haircut for Saturday morning.",
    vorspann:
      "Hello, this is Hermes. I am calling to book a men's haircut for Saturday morning – I am the AI assistant of Max Mustermann, and I will summarise this conversation for Max.",
  },
  fr: {
    satz: "J'appelle pour prendre rendez-vous pour une coupe homme samedi matin.",
    vorspann:
      "Bonjour, ici Hermes. J'appelle pour prendre rendez-vous pour une coupe homme samedi matin – je suis l'assistant IA de Max Mustermann, et je résume cette conversation pour Max.",
  },
});

const SATZ_EIGENE_NUMMER = "Ich rufe an wegen der neuesten Nachrichten.";
const SATZ_MIT_UHRZEIT = "Ich rufe an, um den Termin um 15 Uhr zu bestätigen.";
const SATZ_MIT_UHRZEIT_IM_LOG = "Ich rufe an, um den Termin um ## Uhr zu bestätigen.";
const ERSTE_NACHRICHT_MIT_UHRZEIT =
  "Hallo, hier ist Hermes. Ich rufe an, um den Termin um 15 Uhr zu bestätigen – ich bin der KI-Assistent von Max Mustermann, und ich fasse das Gespräch für Max zusammen.";
const SATZ_SPANISCH = "Llamo para confirmar la cita del sábado.";

const mandant = () => ({
  id: BOOTSTRAP_TENANT_ID,
  status: "active",
  ownerName: AUFTRAGGEBER,
  firstName: VORNAME,
  privateNumber: EIGENE_NUMMER,
});

const begruessungsZeilen = (srv, callId) =>
  srv.stdout.split("\n").filter((zeile) => zeile.includes(`[begruessung] call=${callId} `));

const ZEITGRENZE_MS = 120_000;

async function genauEineBegruessungsZeile({ t, srv, callId, erwartet }) {
  await srv.warteBis(t, () => begruessungsZeilen(srv, callId).length > 0);
  const zeilen = begruessungsZeilen(srv, callId);
  assert.equal(zeilen.length, 1, `je Init genau eine Logzeile [begruessung] für ${callId}: ${JSON.stringify(zeilen)}`);
  assert.ok(zeilen[0].includes(erwartet), `die Logzeile nennt Weg, Rahmen, Sprache, Länge und Satz: ${zeilen[0]}, erwartet ${erwartet}`);
}

const keineOpeningLineZeile = (srv) =>
  assert.ok(!srv.stdout.includes("[opening-line]"), "es gibt keine Logzeile [opening-line] mehr");

describe("Begrüßung über place_call mit Vorspann", () => {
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
  }, { timeout: ZEITGRENZE_MS });

  afterEach(async () => {
    await srv.stop();
  }, { timeout: ZEITGRENZE_MS });

  async function placeCall({ to, language, satz }) {
    const koerper = { to, objective: "Termin vereinbaren", language, opening_sentence: satz };
    const rpc = await readRpcMessage(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", koerper)));
    const callId = rpc.result?.structuredContent?.call_id;
    assert.ok(!rpc.error && rpc.result?.isError !== true && callId, `place_call nimmt den Satz an: ${JSON.stringify(rpc)}`);
    return callId;
  }

  for (const [sprache, { satz, vorspann }] of Object.entries(RAHMEN_DRITTE)) {
    test(`Anruf an Dritte (${sprache}): der Vorspann ist Kopf mit Hermes, Satz ohne Schlusspunkt, Gedankenstrich und KI-Hinweis mit Auftraggeber`, { timeout: ZEITGRENZE_MS }, async () => {
      const callId = await placeCall({ to: DRITTE_NUMMERN[sprache], language: sprache, satz });
      const start = await initInhaltAufPglite(srv, { callId });
      assert.equal(start.dynamic_variables.eroeffnung_gesagt, vorspann, `der Vorspann an Dritte in ${sprache} folgt dem neuen Rahmen`);
    });
  }

  test("Anruf an die eigene Nummer mit Vorspann: genau eine Logzeile weg=vorspann rahmen=eigen mit dem Satz des Aufrufers", { timeout: ZEITGRENZE_MS }, async (t) => {
    const callId = await placeCall({ to: EIGENE_NUMMER, language: "de", satz: SATZ_EIGENE_NUMMER });
    await initInhaltAufPglite(srv, { callId });
    await genauEineBegruessungsZeile({
      t,
      srv,
      callId,
      erwartet: `[begruessung] call=${callId} weg=vorspann rahmen=eigen sprache=de zeichen=${SATZ_EIGENE_NUMMER.length} text="${SATZ_EIGENE_NUMMER}"`,
    });
    keineOpeningLineZeile(srv);
  });
});

const AGENT_ID = "agent_begruessungsrahmen";
const ABSENDER = "+15005550006";
const ANGENOMMEN_UM = new Date("2026-01-01T10:00:00Z").toISOString();
const BINDUNG_DRITTE = "1".padStart(32, "0");
const BINDUNG_SPANISCH = "2".padStart(32, "0");

const gesaeterAnruf = ({ id, bindung, language, satz }) =>
  seedCall({
    id,
    direction: "outbound",
    from: ABSENDER,
    to: DRITTE_NUMMERN.de,
    goal: "Termin bestätigen",
    language,
    answeredAt: ANGENOMMEN_UM,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    streamToken: bindung,
    ...begruessungszeile(satz),
  });

const ANRUF_DRITTE = gesaeterAnruf({ id: "call_rahmen_dritte", bindung: BINDUNG_DRITTE, language: "de", satz: SATZ_MIT_UHRZEIT });
const ANRUF_SPANISCH = gesaeterAnruf({ id: "call_rahmen_spanisch", bindung: BINDUNG_SPANISCH, language: "es", satz: SATZ_SPANISCH });

describe("Begrüßung im Weg ohne Vorspann über den Init-Webhook", () => {
  let srv;

  before(async () => {
    srv = await starteHermesAufPglite({
      env: elInboundInitSpawnEnv(AGENT_ID),
      seed: seedState({ tenants: [mandant()], calls: [ANRUF_DRITTE, ANRUF_SPANISCH] }),
    });
  }, { timeout: ZEITGRENZE_MS });

  after(async () => {
    await srv.stop();
  }, { timeout: ZEITGRENZE_MS });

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
    const text = await antwort.text();
    assert.equal(antwort.status, HTTP_OK, `der Init startet den Anruf: ${text}`);
    return JSON.parse(text);
  }

  test("Anruf an Dritte ohne Vorspann: die erste Nachricht ist der neue Rahmen, die Logzeile heißt weg=agent rahmen=dritt mit # statt Ziffern", { timeout: ZEITGRENZE_MS }, async (t) => {
    const start = await init(ANRUF_DRITTE);
    assert.equal(start.dynamic_variables.eroeffnung, ERSTE_NACHRICHT_MIT_UHRZEIT, "die erste Nachricht an Dritte folgt dem neuen Rahmen");
    await genauEineBegruessungsZeile({
      t,
      srv,
      callId: ANRUF_DRITTE.id,
      erwartet: `[begruessung] call=${ANRUF_DRITTE.id} weg=agent rahmen=dritt sprache=de zeichen=${SATZ_MIT_UHRZEIT.length} text="${SATZ_MIT_UHRZEIT_IM_LOG}"`,
    });
    keineOpeningLineZeile(srv);
  });

  test("Gesprächssprache ohne vorbefüllte Sätze (es): derselbe Dritt-Rahmen wie bei de, die Logzeile heißt rahmen=dritt", { timeout: ZEITGRENZE_MS }, async (t) => {
    const start = await init(ANRUF_SPANISCH);
    assert.match(start.dynamic_variables.eroeffnung, / – /, `auch auf es folgt der KI-Satz nach dem Anlass: ${start.dynamic_variables.eroeffnung}`);
    await genauEineBegruessungsZeile({
      t,
      srv,
      callId: ANRUF_SPANISCH.id,
      erwartet: `[begruessung] call=${ANRUF_SPANISCH.id} weg=agent rahmen=dritt sprache=es zeichen=${SATZ_SPANISCH.length} text="${SATZ_SPANISCH}"`,
    });
  });
});
