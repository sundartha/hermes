import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { LLM_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { starteOpenaiAnbieter, textAntwort, werkzeugAntwort } from "../gemeinsam/openai-anbieter.js";
import { TELNYX_TEST_SIGNATURE_HEADERS, seedCall, seedLaufenderAnruf, seedState, seedWithTelnyxNumber } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const MODELL = "deepseek-v4-pro";
const ZIEL = "+4915112345678";
const GESPRAECH_VOM = "2020-01-01T00:00:00.000Z";
const GESAGT = "Donnerstag um zehn Uhr passt gut.";
const ZUSAMMENFASSUNG = "Termin am Donnerstag um zehn Uhr vereinbart.";
const AUF_DEUTSCH = "Der Tisch für vier Personen ist reserviert.";
const AUF_SPANISCH = "La mesa para cuatro personas está reservada.";

const laufend = mitGespraech(
  seedLaufenderAnruf({
    id: "call_laufend",
    twilioSid: "CAcall_laufend",
    to: ZIEL,
    language: "de",
    transcript: [{ role: "user", text: GESAGT, at: GESPRAECH_VOM }],
  }),
);

const fertig = seedCall({
  id: "call_fertig",
  to: ZIEL,
  language: "de",
  status: "completed",
  startedAt: GESPRAECH_VOM,
  answeredAt: GESPRAECH_VOM,
  endedAt: GESPRAECH_VOM,
  summary: AUF_DEUTSCH,
  result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
});

function antworteWieModell({ tool_choice: wahl }) {
  if (wahl) return werkzeugAntwort(wahl.function.name, { texte: { [AUF_DEUTSCH]: AUF_SPANISCH } });
  return textAntwort(JSON.stringify({ summary: ZUSAMMENFASSUNG, objective_achieved: true, actionItems: [] }));
}

let anbieter;
let gespraeche;
let hermes;

before(async () => {
  anbieter = await starteOpenaiAnbieter(antworteWieModell);
  gespraeche = await starteFertigeGespraeche([laufend]);
  hermes = await starteHermesAufPglite({
    seed: {
      ...seedState({ ...seedWithTelnyxNumber(), calls: [laufend, fertig] }),
      settings: { [BOOTSTRAP_TENANT_ID]: { allowSummaries: true } },
    },
    env: { ...gespraeche.env, ...anbieter.env, CLAUDE_MODEL: MODELL, PRECALL_BRIEFING_MODEL: MODELL, RETENTION_DAYS: "3650" },
  });
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await hermes?.stop();
  await gespraeche?.close();
  await anbieter?.close();
});

const anfrageMit = (text) => anbieter.anfragen.find(({ anfrage }) => JSON.stringify(anfrage.messages).includes(text));

test("Endet ein Anruf, steht die Zusammenfassung des eingestellten OpenAI-kompatiblen Anbieters am Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const antwort = await abrufMitFrist(`${hermes.localUrl}/voice/status?callId=${laufend.id}`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: laufend.twilioSid, CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK);
  const summary = await hermes.warteBis(t, async () => {
    const { calls } = await hermes.leseSpeicher();
    return calls.find(({ id }) => id === laufend.id).summary;
  });
  assert.equal(summary, ZUSAMMENFASSUNG);
  const { weg, authorization } = anfrageMit(GESAGT);
  assert.deepEqual({ weg, authorization }, { weg: "POST /v1/chat/completions", authorization: `Bearer ${LLM_SCHLUESSEL_BEISPIEL}` });
});

test("Fragt ein Kunde einen fertigen Anruf auf Spanisch ab, übersetzt der eingestellte Anbieter die Zusammenfassung über das erzwungene Werkzeug", { timeout: ZEITGRENZE_MS }, async () => {
  const antwort = await abrufMitFrist(`${hermes.localUrl}/api/calls/${fertig.id}?language=es`);
  assert.equal(antwort.status, HTTP_OK);
  assert.equal((await antwort.json()).summary, AUF_SPANISCH);
  const { weg, authorization, anfrage } = anfrageMit(AUF_DEUTSCH);
  assert.deepEqual({ weg, authorization }, { weg: "POST /v1/chat/completions", authorization: `Bearer ${LLM_SCHLUESSEL_BEISPIEL}` });
  assert.deepEqual(anfrage.tool_choice, { type: "function", function: { name: "uebersetzung" } });
});
