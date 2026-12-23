import assert from "node:assert/strict";
import test from "node:test";

import { OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const HTTP_OK = 200;
const NUMMER = "+491713920012";
const BETREIBER_GRENZE_S = 7200;
const OWNER = `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`;

const EL_WEG = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "60000",
  OWNER_SELF_CALL_ENABLED: "true",
});

async function ausgehenderAnruf() {
  const srv = await starteHermesAufPglite({
    env: { ...EL_WEG, OWNER_SELF_CALL_TENANT_IDS: BOOTSTRAP_TENANT_ID },
    seed: seedState({
      tenants: [
        { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER, firstName: OWNER_TEST_FIRST_NAME, privateNumber: NUMMER },
      ],
    }),
  });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: NUMMER, objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren") }),
    });
    const antwort = await res.text();
    assert.equal(res.status, HTTP_OK, antwort);
    const { callId } = JSON.parse(antwort);
    const daten = await initInhaltAufPglite(srv, { callId });
    const anruf = (await srv.leseSpeicher()).calls.find((eintrag) => eintrag.id === callId);
    return { daten, grenzeS: anruf.maxDurationS };
  } finally {
    await srv.stop();
  }
}

function agentPrompt(datei) {
  return agentKonfig(datei).agent.prompt.prompt;
}

test("AK4-1: der Anrufstart nennt dem Agenten die Grenze des Anrufs in Sekunden, beim Betreiber 7200, ohne Deckel von 600", async () => {
  const { daten, grenzeS } = await ausgehenderAnruf();

  assert.equal(grenzeS, BETREIBER_GRENZE_S);
  assert.equal(daten.dynamic_variables.call_limit_s, String(BETREIBER_GRENZE_S));
});

const ABSCHNITT_ZEITLIMIT = "CALL TIME LIMIT:";

test("produktion.json: AK4-2: der Prompt kuendigt das Ende vor der Grenze an und liest dafuer call_limit_s gegen die Gespraechsdauer des Anbieters", () => {
  const prompt = agentPrompt("produktion.json");
  const abschnitt = prompt.split("\n\n").find((teil) => teil.startsWith(ABSCHNITT_ZEITLIMIT));

  assert.ok(abschnitt, "Abschnitt CALL TIME LIMIT fehlt");
  assert.ok(abschnitt.includes("{{call_limit_s}}"));
  assert.ok(abschnitt.includes("{{system__call_duration_secs}}"));
  assert.match(abschnitt, /about 60 seconds/);
  assert.match(abschnitt, /follow CLOSING at once/);
  assert.ok(prompt.indexOf(ABSCHNITT_ZEITLIMIT) < prompt.indexOf("HOW YOU GET TO A RESULT:"));
});

test("staging.json: der Prompt enthaelt keinen Wert, der sich im Gespraech aendert, und keine Ende-Ansage, damit der Prompt-Cache greift", () => {
  const prompt = agentPrompt("staging.json");

  assert.equal(prompt.includes("CALL TIME LIMIT"), false, "Abschnitt CALL TIME LIMIT steht noch im Staging-Prompt");
  assert.equal(prompt.includes("{{call_limit_s}}"), false);
  assert.deepEqual(prompt.match(/\{\{system__[a-z_]+\}\}/g) ?? [], [], "veraenderlicher system__-Platzhalter im Staging-Prompt");
});

const HOECHSTZAHL_RUECKFRAGEN_NUR_IN_PRODUKTION = ", at most once per call";

test("staging.json: ausser dem Abschnitt CALL TIME LIMIT und der Hoechstzahl fuer Rueckfragen ist der Staging-Prompt Wort fuer Wort der Produktions-Prompt", () => {
  const produktion = agentPrompt("produktion.json").replace(HOECHSTZAHL_RUECKFRAGEN_NUR_IN_PRODUKTION, "");
  const ohneAbweichungen = produktion
    .split("\n\n")
    .filter((teil) => !teil.startsWith(ABSCHNITT_ZEITLIMIT))
    .join("\n\n");

  assert.equal(agentPrompt("staging.json"), ohneAbweichungen);
});
