import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { TELNYX_TEST_OWNER_NUMBER, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { KLINGEL_WERKZEUG_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { uhrAnhalten } from "../helpers/test-uhr.js";

const HTTP_OK = 200;
const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const FRAGE_DES_AGENTEN = "Welche Nachrichten soll ich vorlesen?";
const KLINGEL_FRAGE = "Welche konkreten Nachrichten soll ich vorlesen?";
const { turnControl: DEUTSCHE_STEUERTEXTE } = LOCALES.de.prompt;
const FRIST_TIMEOUT_TEXT = DEUTSCHE_STEUERTEXTE.consultTimeout;

const ANTWORTFRIST_SOFORT_ERREICHT_MS = 0;
const STUFENFRIST_MS = 3_000;
const ANRUF_DAUER_S = 600;

const ANRUF_ID = "call_7738_frist_grenze";
const GESPRAECH_ID = `conv_${ANRUF_ID}`;
const BINDUNG_IN_DER_VERGANGENHEIT = "2026-01-01T10:00:00.000Z";
const KLINGEL_RUECKFRAGE_GESTELLT = "2026-01-01T09:58:00.000Z";

const rueckfrageEnv = () => ({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "60000",
  ALLOWED_COUNTRY_CODES: "*",
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: KLINGEL_WERKZEUG_TOKEN,
  CONSULT_WAIT_MS: "300",
  CONSULT_OPEN_MS: "120000",
  EL_CONSULT_DELIVERY_MS: String(STUFENFRIST_MS),
  EL_CONSULT_ACK_MS: String(STUFENFRIST_MS),
  EL_CONSULT_ANSWER_MS: String(ANTWORTFRIST_SOFORT_ERREICHT_MS),
  IN_CALL_CONSULT_ENABLED: "false",
});

const offeneKlingelRueckfrage = () => ({
  id: "c0",
  seq: 0,
  questions: [KLINGEL_FRAGE],
  status: "open",
  askedAt: KLINGEL_RUECKFRAGE_GESTELLT,
  answeredAt: null,
  answeredFacts: 0,
});

const laufenderAnrufMitOffenerKlingel = () =>
  seedCall({
    id: ANRUF_ID,
    to: "+4915122347738",
    maxDurationS: ANRUF_DAUER_S,
    answeredAt: null,
    elevenlabsConversationId: GESPRAECH_ID,
    elBoundAt: BINDUNG_IN_DER_VERGANGENHEIT,
    context: { key_facts: [] },
    consults: [offeneKlingelRueckfrage()],
  });

const KLINGEL_RUECKFRAGE_OEFFNEN_SQL = "UPDATE call SET consults = $1::jsonb WHERE id = ANY($2) RETURNING id";

async function oeffneKlingelRueckfrage(srv) {
  const { rows } = await srv.sql(KLINGEL_RUECKFRAGE_OEFFNEN_SQL, [JSON.stringify([offeneKlingelRueckfrage()]), [ANRUF_ID]]);
  assert.equal(rows.length, 1, "Vorbedingung: der geseedete Anruf traegt nach dem Start seine offene Klingel-Rueckfrage");
}

async function klingelRueckfrage(srv) {
  const call = (await srv.leseSpeicher()).calls.find((eintrag) => eintrag.id === ANRUF_ID);
  return call?.consults?.[0];
}

async function abrufBeiAngehaltenerUhr(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${CONSULT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [TOOL_TOKEN_HEADER]: KLINGEL_WERKZEUG_TOKEN },
    body: JSON.stringify({ conversation_id: GESPRAECH_ID, question: FRAGE_DES_AGENTEN }),
  }).then((ergebnis) => ergebnis, (fehler) => ({ fehler }));
  assert.ok(
    !antwort.fehler,
    `ist die Antwortfrist beim ersten Pruefen genau erreicht, endet das Warten sofort, auch bei angehaltener Uhr (${antwort.fehler?.message})`,
  );
  const text = await antwort.text();
  return { status: antwort.status, text, body: text ? JSON.parse(text) : null };
}

test("Antwortfrist 0 bei angehaltener Uhr: das Warten auf die offene Klingel-Rueckfrage endet beim ersten Pruefen mit dem Frist-Text", async () => {
  const seed = seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }], calls: [laufenderAnrufMitOffenerKlingel()] });
  const srv = await starteHermesAufPglite({ env: rueckfrageEnv(), seed, ownerNumber: TELNYX_TEST_OWNER_NUMBER });
  try {
    await oeffneKlingelRueckfrage(srv);
    await uhrAnhalten(srv);

    const ergebnis = await abrufBeiAngehaltenerUhr(srv);

    assert.equal(ergebnis.status, HTTP_OK, ergebnis.text);
    assert.ok(ergebnis.body.answer.includes(FRIST_TIMEOUT_TEXT), `bei erreichter Antwortfrist kommt der Frist-Text (${ergebnis.text})`);
    assert.ok(ergebnis.body.answer.includes(KLINGEL_FRAGE), `der Agent erfaehrt, welche Klingelfrage unbeantwortet blieb (${ergebnis.text})`);
    const rueckfrage = await klingelRueckfrage(srv);
    assert.ok(rueckfrage?.openingAwaitedAt, "der Abruf hat auf die offene Klingel-Rueckfrage gewartet");
    assert.equal(rueckfrage.status, "open", "die Klingel-Rueckfrage bleibt nach Fristablauf offen");
  } finally {
    await srv.stop();
  }
});
