import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const LEERE_ANTWORT_SCHLIESST = "Leere Antwort schließt die Rückfrage";
const ANRUF_LEER = "call_leere_antwort";
const ANRUF_KOERPER = "call_ungueltiger_koerper";
const ANRUF_QUITTUNG = "call_leere_antwort_quittung";
const RUECKFRAGE = "c0";
const ECHTE_ANTWORT = "Dienstag 10 Uhr passt";
const OFFEN = "open";
const HTTP_BAD_REQUEST = 400;
const HTTP_OK = 200;
const WERKZEUG_GEHEIMNIS = "leere-antwort-werkzeug-geheimnis";
const OFFEN_MS = 20000;
const ZEITGRENZE_MS = 120_000;

const RUECKFRAGE_AN = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: WERKZEUG_GEHEIMNIS,
  CONSULT_OPEN_MS: String(OFFEN_MS),
  EL_CONSULT_DELIVERY_MS: String(OFFEN_MS),
  EL_CONSULT_ACK_MS: "0",
  EL_CONSULT_ANSWER_MS: String(OFFEN_MS),
});

const gespraechVon = (id) => `conv_${id}`;

const laufenderAnruf = (id) =>
  seedCall({
    id,
    status: "active",
    direction: "outbound",
    maxDurationS: 600,
    answeredAt: new Date().toISOString(),
    elevenlabsConversationId: gespraechVon(id),
  });

let srv;
let gatewayVorher;
const offeneWebhooks = [];

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    env: RUECKFRAGE_AN,
    seed: seedState({ calls: [ANRUF_LEER, ANRUF_KOERPER, ANRUF_QUITTUNG].map(laufenderAnruf) }),
  });
  gatewayVorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = srv.localUrl;
});

after(async () => {
  if (gatewayVorher === undefined) delete process.env.GATEWAY_URL;
  else process.env.GATEWAY_URL = gatewayVorher;
  await srv.stop();
  await Promise.allSettled(offeneWebhooks);
});

const anrufIn = (stand, id) => stand.calls.find((c) => c.id === id);
const gespeicherterAnruf = async (id) => anrufIn(await srv.leseSpeicher(), id);
const statusIn = (stand, id) => anrufIn(stand, id)?.consults?.[0]?.status;
const rueckfrageStatus = async (id) => statusIn(await srv.leseSpeicher(), id);

async function stelleRueckfrage(t, id) {
  const webhook = abrufMitFrist(
    `${srv.localUrl}/webhooks/elevenlabs/consult`,
    {
      method: "POST",
      headers: { "x-hermes-tool-token": WERKZEUG_GEHEIMNIS, "Content-Type": "application/json" },
      body: JSON.stringify({ conversation_id: gespraechVon(id), question: "Welcher Termin passt dir?" }),
    },
  );
  offeneWebhooks.push(webhook.catch(() => null));
  await srv.warteBis(t, async () => statusIn(await srv.leseSpeicher(), id) === OFFEN);
}

const answerConsult = () => captureToolHandlers({ consultAllowed: true, language: "de" }).get("answer_consult");

test("answer_consult mit leerer Liste wird abgewiesen, die Rückfrage bleibt offen und nimmt danach die echte Antwort an", { timeout: ZEITGRENZE_MS }, async (t) => {
  await stelleRueckfrage(t, ANRUF_LEER);
  const leer = await answerConsult()({ call_id: ANRUF_LEER, event_id: RUECKFRAGE, answers: [] });
  assert.equal(leer.structuredContent.accepted, false, LEERE_ANTWORT_SCHLIESST);
  assert.equal(await rueckfrageStatus(ANRUF_LEER), OFFEN, LEERE_ANTWORT_SCHLIESST);

  const echt = await answerConsult()({ call_id: ANRUF_LEER, event_id: RUECKFRAGE, answers: [ECHTE_ANTWORT] });
  assert.deepEqual(echt.structuredContent, { accepted: true, merged_facts: 1 });
  assert.ok((await gespeicherterAnruf(ANRUF_LEER)).context.key_facts.includes(ECHTE_ANTWORT));
});

const ZIEL = "+4915112345678";
const sendeAnJson = (pfad, koerper, kopf = { "Content-Type": "application/json" }) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, { method: "POST", headers: kopf, body: koerper });

const ANTWORT_PFAD = `/api/calls/${ANRUF_KOERPER}/consult/answer`;
const QUITTUNG_PFAD = `/api/calls/${ANRUF_QUITTUNG}/consult/answer`;

const UNGUELTIGE_ANTWORT_KOERPER = [
  ["Array leer", "[]", "application/json", "invalid_event_id"],
  ["Array mit Zahl", "[1]", "application/json", "invalid_event_id"],
  ["Text als text/plain", "hallo", "text/plain", "invalid_event_id"],
  ["status null", JSON.stringify({ event_id: RUECKFRAGE, status: null }), "application/json", "invalid_status"],
];

test("Eine Antwort auf die Rückfrage, deren Körper kein Objekt ist oder deren status null ist, wird mit 400 und der passenden Kennung abgewiesen", async () => {
  for (const [fall, koerper, typ, fehler] of UNGUELTIGE_ANTWORT_KOERPER) {
    const antwort = await sendeAnJson(ANTWORT_PFAD, koerper, { "Content-Type": typ });
    assert.equal(antwort.status, HTTP_BAD_REQUEST, fall);
    assert.deepEqual(await antwort.json(), { error: fehler }, fall);
  }
});

test("Meldet der Assistent erst, dass er arbeitet, bleibt die Rückfrage offen und nimmt danach seine Antwort an", { timeout: ZEITGRENZE_MS }, async (t) => {
  await stelleRueckfrage(t, ANRUF_QUITTUNG);
  const quittung = await sendeAnJson(QUITTUNG_PFAD, JSON.stringify({ event_id: RUECKFRAGE, status: "working" }));
  assert.equal(quittung.status, HTTP_OK);
  assert.deepEqual(await quittung.json(), { accepted: true, merged_facts: 0 });
  assert.equal(await rueckfrageStatus(ANRUF_QUITTUNG), OFFEN);
  const endgueltig = await sendeAnJson(QUITTUNG_PFAD, JSON.stringify({ event_id: RUECKFRAGE, answers: [ECHTE_ANTWORT] }));
  assert.equal(endgueltig.status, HTTP_OK);
  assert.deepEqual(await endgueltig.json(), { accepted: true, merged_facts: 1 });
});

const UNGUELTIGE_ANRUF_KOERPER = [
  ["Array leer", "[]", "application/json"],
  ["Array mit Objekt", JSON.stringify([{ to: ZIEL, objective: "x" }]), "application/json"],
  ["Text als text/plain", "hallo", "text/plain"],
];

test("Ein Anrufauftrag, dessen Körper kein Objekt ist, wird mit 400 und to_and_objective_required abgewiesen", async () => {
  for (const [fall, koerper, typ] of UNGUELTIGE_ANRUF_KOERPER) {
    const antwort = await sendeAnJson("/api/calls", koerper, { "Content-Type": typ });
    assert.equal(antwort.status, HTTP_BAD_REQUEST, fall);
    assert.deepEqual(await antwort.json(), { error: "to_and_objective_required" }, `${fall}: Kennung statt Satz`);
  }
});

test("Ein Anrufauftrag mit einer Zahl oder Liste als Sprache wird mit 400 und invalid_language abgewiesen", async () => {
  for (const sprache of [7, ["de"]]) {
    const antwort = await sendeAnJson("/api/calls", JSON.stringify({ to: ZIEL, objective: "x", opening_sentence: satzAusAuftrag("x"), language: sprache }));
    assert.equal(antwort.status, HTTP_BAD_REQUEST, String(sprache));
    assert.equal((await antwort.json()).error, "invalid_language", `language ${JSON.stringify(sprache)}`);
  }
});
