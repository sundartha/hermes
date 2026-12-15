import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall, anthropicAttrappe } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { starteErfolgreicheAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const LEERE_ANTWORT_SCHLIESST = "Leere Antwort schließt die Rückfrage";
const ANRUF_LEER = "call_leere_antwort";
const ANRUF_ARBEITET = "call_working_quittung";
const ANRUF_ROUTE = "call_leere_antwort_route";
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
  srv = await starteHermesAufPglite({
    env: RUECKFRAGE_AN,
    seed: seedState({ calls: [ANRUF_LEER, ANRUF_ARBEITET, ANRUF_ROUTE, ANRUF_QUITTUNG].map(laufenderAnruf) }),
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
    { wartezeitMs: OFFEN_MS },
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

test("die leere Liste bekommt am Eingang dieselbe 400-Meldung wie ein fehlendes answers", { timeout: ZEITGRENZE_MS }, async (t) => {
  await stelleRueckfrage(t, ANRUF_ROUTE);
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${ANRUF_ROUTE}/consult/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event_id: RUECKFRAGE, answers: [] }),
  });
  assert.equal(antwort.status, HTTP_BAD_REQUEST, LEERE_ANTWORT_SCHLIESST);
  assert.deepEqual(await antwort.json(), { error: "answers ist Pflicht" });
  assert.equal(await rueckfrageStatus(ANRUF_ROUTE), OFFEN);
});

test("answer_consult mit status working ohne answers quittiert weiter und lässt die Rückfrage offen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await stelleRueckfrage(t, ANRUF_ARBEITET);
  const quittung = await answerConsult()({ call_id: ANRUF_ARBEITET, event_id: RUECKFRAGE, status: "working" });
  assert.equal(quittung.structuredContent.accepted, true);
  assert.equal(await rueckfrageStatus(ANRUF_ARBEITET), OFFEN);
});

const ZIEL = "+4915112345678";
const TELNYX_BESITZER = { e164: "+13125550100", provider: "telnyx", providerAgentPhoneNumberId: "phnum_leere_antwort" };

async function placeCallMitBriefing(context) {
  const sprache = await starteErfolgreicheAttrappe("leere", [BOOTSTRAP_TENANT_ID]);
  const anrufServer = await starteHermesAufPglite({
    env: {
      ...sprache.env,
      ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
      ASSISTANT_CONTEXT_ENABLED: "true",
      PRECALL_BRIEFING_ENABLED: "true",
    },
    ownerNumber: TELNYX_BESITZER,
  });
  try {
    const briefingVorher = anthropicAttrappe.anfragen();
    const antwort = await abrufMitFrist(`${anrufServer.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: ZIEL, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren.", ...(context ? { context } : {}) }),
    });
    return { status: antwort.status, body: await antwort.json(), briefings: anthropicAttrappe.anfragen() - briefingVorher };
  } finally {
    await anrufServer.stop();
    await sprache.close();
  }
}

test("place_call mit summary und key_facts wird angenommen und nennt die Zahl der Fakten", async () => {
  const ergebnis = await placeCallMitBriefing({ summary: "Stammkunde", key_facts: ["Name Mueller", "vormittags"] });
  assert.equal(ergebnis.status, HTTP_OK);
  assert.equal(ergebnis.body.context_received.key_facts_count, 2);
});

test("place_call mit leerer key_facts-Liste ruft das Vorab-Briefing nicht auf", async () => {
  const ergebnis = await placeCallMitBriefing({ key_facts: [] });
  assert.equal(ergebnis.status, HTTP_OK);
  assert.equal(ergebnis.briefings, 0);
  assert.equal(ergebnis.body.context_received.key_facts_count, 0);
});

test("Positivkontrolle: place_call ohne context ruft das Vorab-Briefing auf", async () => {
  const ergebnis = await placeCallMitBriefing(null);
  assert.ok(ergebnis.briefings > 0);
});

const sendeAnJson = (pfad, koerper, kopf = { "Content-Type": "application/json" }) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, { method: "POST", headers: kopf, body: koerper });

const ANTWORT_PFAD = `/api/calls/${ANRUF_ROUTE}/consult/answer`;
const QUITTUNG_PFAD = `/api/calls/${ANRUF_QUITTUNG}/consult/answer`;

const UNGUELTIGE_ANTWORT_KOERPER = [
  ["Array leer", "[]", "application/json", "event_id ist ungueltig"],
  ["Array mit Zahl", "[1]", "application/json", "event_id ist ungueltig"],
  ["Text als text/plain", "hallo", "text/plain", "event_id ist ungueltig"],
  ["event_id als Zahl", JSON.stringify({ event_id: 0 }), "application/json", "event_id ist ungueltig"],
  ["event_id null", JSON.stringify({ event_id: null }), "application/json", "event_id ist ungueltig"],
  ["status null", JSON.stringify({ event_id: RUECKFRAGE, status: null }), "application/json", "status ist ungueltig"],
  ["status Zahl", JSON.stringify({ event_id: RUECKFRAGE, status: 1 }), "application/json", "status ist ungueltig"],
  ["status unbekannt", JSON.stringify({ event_id: RUECKFRAGE, status: "x" }), "application/json", "status ist ungueltig"],
  ["answers fehlt", JSON.stringify({ event_id: RUECKFRAGE }), "application/json", "answers ist Pflicht"],
];

test("consult/answer: jeder Körper ohne gültige Felder antwortet 400 mit dem Text der Handprüfung", async () => {
  for (const [fall, koerper, typ, fehler] of UNGUELTIGE_ANTWORT_KOERPER) {
    const antwort = await sendeAnJson(ANTWORT_PFAD, koerper, { "Content-Type": typ });
    assert.equal(antwort.status, HTTP_BAD_REQUEST, fall);
    assert.deepEqual(await antwort.json(), { error: fehler }, fall);
  }
});

test("consult/answer: status working quittiert, danach nimmt answers die Antwort an", { timeout: ZEITGRENZE_MS }, async (t) => {
  await stelleRueckfrage(t, ANRUF_QUITTUNG);
  const quittung = await sendeAnJson(QUITTUNG_PFAD, JSON.stringify({ event_id: RUECKFRAGE, status: "working" }));
  assert.equal(quittung.status, HTTP_OK);
  assert.deepEqual(await quittung.json(), { accepted: true, merged_facts: 0 });
  const endgueltig = await sendeAnJson(QUITTUNG_PFAD, JSON.stringify({ event_id: RUECKFRAGE, answers: [ECHTE_ANTWORT] }));
  assert.equal(endgueltig.status, HTTP_OK);
  assert.deepEqual(await endgueltig.json(), { accepted: true, merged_facts: 1 });
});

const UNGUELTIGE_ANRUF_KOERPER = [
  ["Array leer", "[]", "application/json"],
  ["Array mit Objekt", JSON.stringify([{ to: ZIEL, objective: "x" }]), "application/json"],
  ["Text als text/plain", "hallo", "text/plain"],
  ["to Zahl", JSON.stringify({ to: 4915112345678, objective: "x" }), "application/json"],
  ["objective null", JSON.stringify({ to: ZIEL, objective: null }), "application/json"],
];

test("POST /api/calls: Körper ohne to und objective antwortet 400 mit der Kennung der Handprüfung", async () => {
  for (const [fall, koerper, typ] of UNGUELTIGE_ANRUF_KOERPER) {
    const antwort = await sendeAnJson("/api/calls", koerper, { "Content-Type": typ });
    assert.equal(antwort.status, HTTP_BAD_REQUEST, fall);
    assert.deepEqual(await antwort.json(), { error: "to_and_objective_required" }, `${fall}: Kennung statt Satz`);
  }
});

test("POST /api/calls: language als Zahl und Array antwortet 400 vor den Gates", async () => {
  for (const sprache of [7, ["de"]]) {
    const antwort = await sendeAnJson("/api/calls", JSON.stringify({ to: ZIEL, objective: "x", opening_sentence: satzAusAuftrag("x"), language: sprache }));
    assert.equal(antwort.status, HTTP_BAD_REQUEST, String(sprache));
    assert.match((await antwort.json()).error, /./);
  }
});
