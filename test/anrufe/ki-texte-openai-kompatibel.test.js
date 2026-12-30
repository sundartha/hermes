import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { LLM_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { starteOpenaiAnbieter, textAntwort, werkzeugAntwort } from "../gemeinsam/openai-anbieter.js";
import { uebersetzungNachSchema } from "../helpers/uebersetzung-nach-schema.js";
import { TELNYX_TEST_SIGNATURE_HEADERS, seedCall, seedLaufenderAnruf, seedState, seedWithTelnyxNumber } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const MODELL = "modell-neu";
const MODELL_VORBEREITUNG = "modell-vorbereitung";
const PREISE = "modell-neu=0.50/2.00,modell-vorbereitung=0.05/0.20";
const ZIEL = "+4915112345678";
const GESPRAECH_VOM = "2020-01-01T00:00:00.000Z";
const GESAGT = "Donnerstag um zehn Uhr passt gut.";
const ZUSAMMENFASSUNG = "Termin am Donnerstag um zehn Uhr vereinbart.";
const AUF_DEUTSCH = "Der Tisch für vier Personen ist reserviert.";
const AUF_SPANISCH = "La mesa para cuatro personas está reservada.";

const VERBRAUCH = {
  prompt_tokens: 1000,
  completion_tokens: 100,
  total_tokens: 1100,
  prompt_tokens_details: { cached_tokens: 960 },
};
const KI_BUCHUNGEN = `SELECT 'gebucht' AS stand, zweck, modell, eingabe_tokens::float8 AS eingabe,
    cache_schreib_tokens::float8 AS cache_schreib, cache_lese_tokens::float8 AS cache_lese,
    ausgabe_tokens::float8 AS ausgabe, kosten_mikro_usd::float8 AS mikro_usd
  FROM anruf_ki_kosten WHERE call_id = $1
  UNION ALL
  SELECT 'offen: ' || grund, zweck, modell, eingabe_tokens::float8, cache_schreib_tokens::float8,
    cache_lese_tokens::float8, ausgabe_tokens::float8, NULL
  FROM anruf_ki_offen WHERE call_id = $1`;

const laufenderAnruf = (id) => mitGespraech(
  seedLaufenderAnruf({
    id,
    twilioSid: `CA${id}`,
    to: ZIEL,
    language: "de",
    transcript: [{ role: "user", text: GESAGT, at: GESPRAECH_VOM }],
  }),
);
const laufend = laufenderAnruf("call_laufend");
const abgerechnet = laufenderAnruf("call_abgerechnet");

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

function antworteWieModell(anfrage) {
  const { tool_choice: wahl } = anfrage;
  if (wahl) return werkzeugAntwort(wahl.function.name, { texte: uebersetzungNachSchema(anfrage, [AUF_DEUTSCH], () => AUF_SPANISCH) });
  return textAntwort(JSON.stringify({ summary: ZUSAMMENFASSUNG, objective_achieved: true, actionItems: [] }));
}

let anbieter;
let gespraeche;
let hermes;

before(async () => {
  anbieter = await starteOpenaiAnbieter(antworteWieModell, { verbrauch: VERBRAUCH });
  gespraeche = await starteFertigeGespraeche([laufend, abgerechnet]);
  hermes = await starteHermesAufTestdatenbank({
    seed: {
      ...seedState({ ...seedWithTelnyxNumber(), calls: [laufend, abgerechnet, fertig] }),
      settings: { [BOOTSTRAP_TENANT_ID]: { allowSummaries: true } },
    },
    env: {
      ...gespraeche.env,
      ...anbieter.env,
      LLM_MODEL: MODELL,
      PRECALL_BRIEFING_MODEL: MODELL_VORBEREITUNG,
      LLM_PRICES: PREISE,
      RETENTION_DAYS: "3650",
    },
  });
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await hermes?.stop();
  await gespraeche?.close();
  await anbieter?.close();
});

const anfrageMit = (text) => anbieter.anfragen.find(({ anfrage }) => JSON.stringify(anfrage.messages).includes(text));

async function beendeAnruf({ id, twilioSid }) {
  const antwort = await abrufMitFrist(`${hermes.localUrl}/voice/status?callId=${id}`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: twilioSid, CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK);
}

test("Endet ein Anruf, steht die Zusammenfassung des eingestellten OpenAI-kompatiblen Anbieters am Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  await beendeAnruf(laufend);
  const summary = await hermes.warteBis(t, async () => {
    const { calls } = await hermes.leseSpeicher();
    return calls.find(({ id }) => id === laufend.id).summary;
  });
  assert.equal(summary, ZUSAMMENFASSUNG);
  const { weg, authorization } = anfrageMit(GESAGT);
  assert.deepEqual({ weg, authorization }, { weg: "POST /v1/chat/completions", authorization: `Bearer ${LLM_SCHLUESSEL_BEISPIEL}` });
});

test("Endet ein Anruf, ist die Zusammenfassung zum Preis aus LLM_PRICES gebucht, der Teil aus dem Zwischenspeicher zum vollen Eingabepreis", { timeout: ZEITGRENZE_MS }, async (t) => {
  await beendeAnruf(abgerechnet);
  const buchungen = await hermes.warteBis(t, async () => {
    const { rows } = await hermes.sql(KI_BUCHUNGEN, [abgerechnet.id]);
    return rows.length ? rows : null;
  });
  assert.deepEqual(buchungen, [
    { stand: "gebucht", zweck: "zusammenfassung", modell: MODELL, eingabe: 40, cache_schreib: 0, cache_lese: 960, ausgabe: 100, mikro_usd: 700 },
  ]);
});

test("Fragt ein Kunde einen fertigen Anruf auf Spanisch ab, übersetzt das Modell aus LLM_MODEL beim eingestellten Anbieter die Zusammenfassung über das erzwungene Werkzeug", { timeout: ZEITGRENZE_MS }, async () => {
  const antwort = await abrufMitFrist(`${hermes.localUrl}/api/calls/${fertig.id}?language=es`);
  assert.equal(antwort.status, HTTP_OK);
  assert.equal((await antwort.json()).summary, AUF_SPANISCH);
  const { weg, authorization, anfrage } = anfrageMit(AUF_DEUTSCH);
  assert.deepEqual({ weg, authorization }, { weg: "POST /v1/chat/completions", authorization: `Bearer ${LLM_SCHLUESSEL_BEISPIEL}` });
  assert.equal(anfrage.model, MODELL);
  assert.deepEqual(anfrage.tool_choice, { type: "function", function: { name: "uebersetzung" } });
});
