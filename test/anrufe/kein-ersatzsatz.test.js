import assert from "node:assert/strict";
import { after, test } from "node:test";

import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { VORSPANN_RUECKFALL } from "../../src/elevenlabs/vorspann-pruefung.ts";
import {
  OWNER_TEST_FIRST_NAME,
  OWNER_TEST_LAST_NAME,
  begruessungszeile,
  mcpPost,
  readRpcMessage,
  seedState,
  toolCall,
} from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { pinCall, pinStore } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";
import { erzeugeTexte, makeSpeicherTexteErzeugt } from "../../src/anrufe/eingang.ts";

const EIGENE_NUMMER = "+491713920012";
const KOPF_EIGENE_NUMMER = "Hey, hier ist Hermes, dein KI-Assistent.";
const SATZ = "Ich rufe an, um den Termin am 3. März um 15 Uhr für 40 € zu bestätigen.";
const SATZ_NACH_GRUSS = "ich rufe an, um den Termin am 3. März um 15 Uhr für 40 € zu bestätigen.";
const VOICEMAIL_NACH_SATZ = "Ich versuche es später noch einmal.";
const ERSATZSAETZE = ["Ich rufe an, um ein kurzes Anliegen zu klären.", "Es geht um Folgendes:", "Wie sieht es damit aus?"];

const GESPEICHERTE_ZEILE = "Ich rufe an, um einen Termin zur Bremsenprüfung zu vereinbaren.";
const VERAENDERTE_ZEILE = "Ich rufe an, um einen Termin zur Reifenmontage zu vereinbaren.";

const srv = await starteHermesAufTestdatenbank({
  env: {
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    ELEVENLABS_RESULT_POLL_MS: "60000",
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
after(() => srv.stop());

async function placeCall(satz) {
  const koerper = { to: EIGENE_NUMMER, objective: "Termin bestätigen", language: "de", opening_sentence: satz };
  const rpc = await readRpcMessage(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", koerper)));
  const callId = rpc.result?.structuredContent?.call_id;
  assert.ok(!rpc.error && rpc.result?.isError !== true && callId, `place_call nimmt den Satz an: ${JSON.stringify(rpc)}`);
  return callId;
}

const callId = await placeCall(SATZ);
const { dynamic_variables: variablen } = await initInhaltAufTestdatenbank(srv, { callId });

test("Ein Satz mit Zahlen, Uhrzeit und Preis steht unverändert im Vorspann, in opening_line und in der gespeicherten Zeile", async () => {
  assert.equal(
    variablen.eroeffnung_gesagt,
    `${KOPF_EIGENE_NUMMER} ${SATZ}`,
    "der Vorspann an die eigene Nummer spricht den Satz des Aufrufers Zeichen für Zeichen",
  );
  assert.equal(variablen.opening_line, SATZ_NACH_GRUSS, "opening_line ist der Satz, nach der Begrüßung klein begonnen");
  const gespeichert = (await srv.leseSpeicher()).calls.find((anruf) => anruf.id === callId);
  assert.equal(gespeichert.openingLine, SATZ, "die gespeicherte Zeile ist der Satz des Aufrufers");
});

test("Die Anrufbeantworter-Nachricht enthält den Satz unverändert und keine angehängte Frage", () => {
  const { voicemail_line: voicemail } = variablen;
  assert.ok(
    voicemail.includes(`${SATZ} ${VOICEMAIL_NACH_SATZ}`),
    `voicemail_line trägt den Satz des Aufrufers ohne angehängte Frage direkt vor dem Schluss: ${voicemail}`,
  );
  assert.deepEqual(ERSATZSAETZE.filter((ersatz) => voicemail.includes(ersatz)), [], `kein Ersatzsatz in ${voicemail}`);
});

test("Fehlt die gespeicherte Zeile oder passt sie nicht zum Hash, fällt der Vorspann mit dem Grund eroeffnung zurück, ohne Sprachausgabe", async () => {
  const syntheseTexte = [];
  const synthese = async (text) => {
    syntheseTexte.push(text);
    return { ok: false };
  };
  const erzeuger = elevenlabsOutbound().makeVorspannErzeuger({ store: pinStore(), texte: erzeugeTexte(makeSpeicherTexteErzeugt()), synthese });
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
