import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { VORSPANN_RUECKFALL } from "../../src/elevenlabs/vorspann-pruefung.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  OWNER_TEST_FIRST_NAME,
  OWNER_TEST_LAST_NAME,
  begruessungszeile,
  mcpPost,
  readRpcMessage,
  seedCall,
  seedState,
  toolCall,
} from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { pinCall, pinStore } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";
import { erzeugeTexte } from "../../src/anrufe/eingang.ts";

const HTTP_OK = 200;
const EIGENE_NUMMER = "+491713920012";
const KOPF_EIGENE_NUMMER = "Hey, hier ist Hermes, dein KI-Assistent.";
const SATZ = "Ich rufe an, um den Termin am 3. März um 15 Uhr für 40 € zu bestätigen.";
const SATZ_NACH_GRUSS = "ich rufe an, um den Termin am 3. März um 15 Uhr für 40 € zu bestätigen.";
const VOICEMAIL_NACH_SATZ = "Ich versuche es später noch einmal.";
const ERSATZSAETZE = ["Ich rufe an, um ein kurzes Anliegen zu klären.", "Es geht um Folgendes:", "Wie sieht es damit aus?"];

const AGENT_ID = "agent_kein_ersatz";
const ABSENDER = "+15005550006";
const ANGERUFENER = "+491737250000";
const ANGENOMMEN_UM = new Date("2026-01-01T10:00:00Z").toISOString();
const GESPEICHERTE_ZEILE = "Ich rufe an, um einen Termin zur Bremsenprüfung zu vereinbaren.";
const VERAENDERTE_ZEILE = "Ich rufe an, um einen Termin zur Reifenmontage zu vereinbaren.";

const ohneErsatzsatz = (text, fall) => {
  for (const ersatz of ERSATZSAETZE) assert.ok(!text.includes(ersatz), `${fall}: kein Text des Anrufs enthält „${ersatz}“, gefunden in ${text}`);
};

function starteHermesMitEigenerNummer() {
  return starteHermesAufPglite({
    env: {
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
      ELEVENLABS_OUTBOUND_VORSPANN: "true",
      ELEVENLABS_RESULT_POLL_MS: "60000",
      OWNER_SELF_CALL_ENABLED: "true",
      OWNER_SELF_CALL_TENANT_IDS: BOOTSTRAP_TENANT_ID,
    },
    seed: seedState({
      tenants: [
        {
          id: BOOTSTRAP_TENANT_ID,
          status: "active",
          ownerName: `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`,
          firstName: OWNER_TEST_FIRST_NAME,
          privateNumber: EIGENE_NUMMER,
        },
      ],
      profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } },
    }),
  });
}

async function placeCall(srv, satz) {
  const koerper = { to: EIGENE_NUMMER, objective: "Termin bestätigen", language: "de", opening_sentence: satz };
  const rpc = await readRpcMessage(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", koerper)));
  const callId = rpc.result?.structuredContent?.call_id;
  assert.ok(!rpc.error && rpc.result?.isError !== true && callId, `place_call nimmt den Satz an: ${JSON.stringify(rpc)}`);
  return callId;
}

test("Ein Satz mit Zahlen, Uhrzeit und Preis steht unverändert im Vorspann, in opening_line und in der gespeicherten Zeile", async () => {
  const srv = await starteHermesMitEigenerNummer();
  try {
    const callId = await placeCall(srv, SATZ);
    const start = await initInhaltAufPglite(srv, { callId });
    assert.equal(
      start.dynamic_variables.eroeffnung_gesagt,
      `${KOPF_EIGENE_NUMMER} ${SATZ}`,
      "der Vorspann an die eigene Nummer spricht den Satz des Aufrufers Zeichen für Zeichen",
    );
    assert.equal(start.dynamic_variables.opening_line, SATZ_NACH_GRUSS, "opening_line ist der Satz, nach der Begrüßung klein begonnen");
    const gespeichert = (await srv.leseSpeicher()).calls.find((anruf) => anruf.id === callId);
    assert.equal(gespeichert.openingLine, SATZ, "die gespeicherte Zeile ist der Satz des Aufrufers");
  } finally {
    await srv.stop();
  }
});

test("Die Anrufbeantworter-Nachricht enthält den Satz unverändert und keine angehängte Frage", async () => {
  const srv = await starteHermesMitEigenerNummer();
  try {
    const callId = await placeCall(srv, SATZ);
    const { voicemail_line: voicemail } = (await initInhaltAufPglite(srv, { callId })).dynamic_variables;
    assert.ok(
      voicemail.includes(`${SATZ} ${VOICEMAIL_NACH_SATZ}`),
      `voicemail_line trägt den Satz des Aufrufers ohne angehängte Frage direkt vor dem Schluss: ${voicemail}`,
    );
    ohneErsatzsatz(voicemail, "voicemail_line");
  } finally {
    await srv.stop();
  }
});

const BINDUNG_OHNE_ZEILE = "1".padStart(32, "0");
const BINDUNG_VERAENDERT = "2".padStart(32, "0");

const gesaeterAnruf = ({ id, bindung, zeile }) =>
  seedCall({
    id,
    direction: "outbound",
    from: ABSENDER,
    to: ANGERUFENER,
    goal: "Termin vereinbaren",
    answeredAt: ANGENOMMEN_UM,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    streamToken: bindung,
    ...zeile,
  });

const ANRUF_OHNE_ZEILE = gesaeterAnruf({ id: "call_ohne_zeile", bindung: BINDUNG_OHNE_ZEILE, zeile: {} });
const ANRUF_VERAENDERT = gesaeterAnruf({
  id: "call_zeile_veraendert",
  bindung: BINDUNG_VERAENDERT,
  zeile: { openingLine: VERAENDERTE_ZEILE, openingLineSha256: begruessungszeile(GESPEICHERTE_ZEILE).openingLineSha256 },
});

async function init(srv, call) {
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

test("Fehlt die gespeicherte Zeile oder passt sie nicht zum Hash, antwortet der Init mit Fehler und spricht keinen Ersatzsatz", async () => {
  const srv = await starteHermesAufPglite({
    env: elInboundInitSpawnEnv(AGENT_ID),
    seed: seedState({ calls: [ANRUF_OHNE_ZEILE, ANRUF_VERAENDERT] }),
  });
  try {
    for (const [fall, call] of [
      ["Alt-Datensatz ohne Zeile", ANRUF_OHNE_ZEILE],
      ["Zeile passt nicht zum Hash", ANRUF_VERAENDERT],
    ]) {
      const antwort = await init(srv, call);
      assert.notEqual(antwort.status, HTTP_OK, `${fall}: der Anrufstart bricht ab statt einen Ersatz zu sprechen: ${antwort.text}`);
      ohneErsatzsatz(antwort.text, fall);
      assert.ok(!antwort.text.includes(VERAENDERTE_ZEILE), `${fall}: die veränderte Zeile wird nie gesendet`);
    }
  } finally {
    await srv.stop();
  }
});

test("Fehlt die gespeicherte Zeile oder passt sie nicht zum Hash, fällt der Vorspann mit dem Grund eroeffnung zurück, ohne Sprachausgabe", async () => {
  const syntheseTexte = [];
  const synthese = async (text) => {
    syntheseTexte.push(text);
    return { ok: false };
  };
  const erzeuger = elevenlabsOutbound().makeVorspannErzeuger({ store: pinStore(), texte: erzeugeTexte(), synthese });
  for (const [fall, call] of [
    ["Alt-Datensatz ohne Zeile", pinCall()],
    ["Zeile passt nicht zum Hash", { ...pinCall(), ...begruessungszeile(GESPEICHERTE_ZEILE), openingLine: VERAENDERTE_ZEILE }],
  ]) {
    assert.deepEqual(
      await erzeuger(call),
      { rueckfall: VORSPANN_RUECKFALL.EROEFFNUNG },
      `${fall}: der Vorspann-Rückfall heißt eroeffnung`,
    );
  }
  assert.deepEqual(syntheseTexte, [], "ohne gültige Zeile wird kein Text an die Sprachausgabe gegeben");
});
