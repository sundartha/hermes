import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { TELNYX_TEST_OWNER_NUMBER, mcpPost, nowSeconds, readToolResult, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { KLINGEL_WERKZEUG_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { beinLegtAuf, initInhaltFuer } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const MS_JE_S = 1000;

const KLINGEL_FRAGE = "Welche konkreten Nachrichten soll ich vorlesen?";
const ZWEITE_KLINGEL_FRAGE = "In welcher Reihenfolge soll ich sie vorlesen?";
const KLINGEL_ANTWORT = "Meldung A";
const EIGENE_FRAGE = "Darf ich die Adresse nennen?";
const EIGENE_ANTWORT = "Nein, die Adresse bleibt privat.";
const WERKZEUG_FUER_RUECKFRAGEN = "get_consult";
const KLINGEL_EREIGNIS = "c0";
const EIGENES_EREIGNIS = "c1";
const SPRACHEN = ["de", "en", "fr"];

const ANTWORTFRIST_MS = 20_000;
const HALTEZEIT_MS = 45_000;
const ANRUF_DAUER_S = 600;
const GEFRAGT_VOR_S = 60;
const VERBUNDEN_VOR_S = 30;

const UMGEBUNG = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "60000",
  ALLOWED_COUNTRY_CODES: "*",
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: KLINGEL_WERKZEUG_TOKEN,
  CONSULT_WAIT_MS: "300",
  CONSULT_OPEN_MS: "600000",
  EL_CONSULT_DELIVERY_MS: String(ANTWORTFRIST_MS),
  EL_CONSULT_ACK_MS: "0",
  EL_CONSULT_ANSWER_MS: String(ANTWORTFRIST_MS),
});

const vorSekunden = (sekunden) => new Date((nowSeconds() - sekunden) * MS_JE_S).toISOString();
const anrufIn = (sprache) => `call_8548_klingel_${sprache}`;
const gespraechVon = (callId) => `conv_${callId}`;

const offeneKlingelRueckfrage = (fragen) => ({
  id: KLINGEL_EREIGNIS,
  seq: 0,
  questions: fragen,
  status: "open",
  askedAt: vorSekunden(GEFRAGT_VOR_S),
  answeredAt: null,
  answeredFacts: 0,
});

const laufenderAnruf = (sprache, nummer) =>
  seedCall({
    id: anrufIn(sprache),
    to: `+4915132234${String(nummer).padStart(4, "0")}`,
    language: sprache,
    status: "active",
    direction: "outbound",
    maxDurationS: ANRUF_DAUER_S,
    answeredAt: vorSekunden(VERBUNDEN_VOR_S),
    elevenlabsConversationId: gespraechVon(anrufIn(sprache)),
    elBoundAt: vorSekunden(VERBUNDEN_VOR_S),
    context: { key_facts: [] },
  });

async function oeffneKlingelfrageNachDemStart(srv, callIds, fragen) {
  const { rows } = await srv.sql("UPDATE call SET consults = $1::jsonb WHERE id = ANY($2) RETURNING id", [
    JSON.stringify([offeneKlingelRueckfrage(fragen)]),
    callIds,
  ]);
  assert.equal(rows.length, callIds.length, "Vorbedingung: jeder Anruf traegt seine offene Klingelfrage");
}

async function gespeicherterAnruf(srv, callId) {
  const { calls } = await srv.leseSpeicher();
  return calls.find((anruf) => anruf.id === callId);
}

async function mitOffenerKlingelfrage(lauf, { sprachen = ["de"], fragen = [KLINGEL_FRAGE] } = {}) {
  const srv = await starteHermesAufPglite({
    env: UMGEBUNG,
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }], calls: sprachen.map(laufenderAnruf) }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  try {
    await oeffneKlingelfrageNachDemStart(srv, sprachen.map(anrufIn), fragen);
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

async function agentFragt(srv, callId, frage = EIGENE_FRAGE) {
  const antwort = await abrufMitFrist(
    `${srv.localUrl}/webhooks/elevenlabs/consult`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-hermes-tool-token": KLINGEL_WERKZEUG_TOKEN },
      body: JSON.stringify({ conversation_id: gespraechVon(callId), question: frage }),
    },
    { wartezeitMs: HALTEZEIT_MS },
  );
  return { status: antwort.status, body: await antwort.json() };
}

async function auftraggeberAntwortet(srv, callId, { ereignis, antwort }) {
  const annahme = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/consult/answer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ event_id: ereignis, answers: [antwort] }),
  });
  assert.deepEqual(await annahme.json(), { accepted: true, merged_facts: 1 }, "Vorbedingung: die Antwort des Auftraggebers wird angenommen");
}

const agentWartetAufKlingelfrage = (t, srv, callId) =>
  srv.warteBis(t, async () => {
    const { consults } = await gespeicherterAnruf(srv, callId);
    return Boolean(consults[0].openingAwaitedAt);
  });

function pruefeKlingelAntwort({ status, body }, { fragen = [KLINGEL_FRAGE], antwort = KLINGEL_ANTWORT } = {}) {
  assert.equal(status, HTTP_OK, JSON.stringify(body));
  assert.equal(body.status, "answered", JSON.stringify(body));
  assert.ok(body.answer.includes(antwort), `der Agent bekommt die Antwort des Auftraggebers (${body.answer})`);
  pruefeKlingelfrageGenannt(body, fragen);
}

function pruefeKlingelfrageGenannt({ answer }, fragen = [KLINGEL_FRAGE]) {
  assert.deepEqual(
    [...answer.matchAll(/"([^"]*)"/g)].map((treffer) => treffer[1]),
    fragen,
    `der Hinweis nennt genau die vorab gestellten Fragen, keine erfundene und keine fehlende (${answer})`,
  );
  for (const frage of fragen)
    assert.ok(
      answer.includes(frage),
      `der Agent erfaehrt, dass es um die vorab gestellte Frage "${frage}" geht und nicht um seine eigene (${answer})`,
    );
  assert.ok(
    answer.includes(WERKZEUG_FUER_RUECKFRAGEN),
    `der Agent erfaehrt, dass er eine andere Frage mit ${WERKZEUG_FUER_RUECKFRAGEN} erneut stellen muss (${answer})`,
  );
}

async function pruefeEigeneFrageKommtDurch(srv, callId) {
  const agent = agentFragt(srv, callId);
  const abfrage = await abrufMitFrist(
    `${srv.localUrl}/api/calls/${callId}/consult?after=${KLINGEL_EREIGNIS}`,
    {},
    { wartezeitMs: HALTEZEIT_MS },
  );
  assert.deepEqual(
    await abfrage.json(),
    { event: "consult", eventId: EIGENES_EREIGNIS, questions: [EIGENE_FRAGE] },
    "die erneut gestellte eigene Frage des Agenten erreicht den Auftraggeber",
  );
  await auftraggeberAntwortet(srv, callId, { ereignis: EIGENES_EREIGNIS, antwort: EIGENE_ANTWORT });
  assert.deepEqual(
    await agent,
    { status: HTTP_OK, body: { status: "answered", reason: null, answer: EIGENE_ANTWORT } },
    "der Agent bekommt genau die Antwort auf seine eigene Frage",
  );
}

test("Fragt der Agent etwas anderes, nennt die Antwort auf die vorab gestellte Frage diese Frage, und seine eigene kommt beim zweiten Mal durch", { timeout: ZEITGRENZE_MS }, () =>
  mitOffenerKlingelfrage(async (srv) => {
    const callId = anrufIn("de");
    await auftraggeberAntwortet(srv, callId, { ereignis: KLINGEL_EREIGNIS, antwort: KLINGEL_ANTWORT });

    pruefeKlingelAntwort(await agentFragt(srv, callId));
    await pruefeEigeneFrageKommtDurch(srv, callId);
  }));

test("Wartet der Agent schon, wenn die Antwort auf die vorab gestellte Frage eintrifft, nennt sie ebenfalls diese Frage", { timeout: ZEITGRENZE_MS }, (t) =>
  mitOffenerKlingelfrage(async (srv) => {
    const callId = anrufIn("de");
    const agent = agentFragt(srv, callId);
    await agentWartetAufKlingelfrage(t, srv, callId);
    await auftraggeberAntwortet(srv, callId, { ereignis: KLINGEL_EREIGNIS, antwort: KLINGEL_ANTWORT });

    pruefeKlingelAntwort(await agent);
    await pruefeEigeneFrageKommtDurch(srv, callId);
  }));

test("Bleibt die vorab gestellte Frage bis zur Frist unbeantwortet, erfaehrt der Agent, welche Frage offen ist, und jede spaetere Antwort gehoert erkennbar zu ihrer Frage", { timeout: ZEITGRENZE_MS }, (t) =>
  mitOffenerKlingelfrage(async (srv) => {
    const callId = anrufIn("de");
    await uhrAnhalten(srv);
    const agent = agentFragt(srv, callId);
    await agentWartetAufKlingelfrage(t, srv, callId);
    await uhrVorstellen(srv, ANTWORTFRIST_MS);

    const { status, body } = await agent;
    assert.equal(status, HTTP_OK, JSON.stringify(body));
    assert.equal(body.status, "timeout", JSON.stringify(body));
    pruefeKlingelfrageGenannt(body);

    await pruefeEigeneFrageKommtDurch(srv, callId);

    await auftraggeberAntwortet(srv, callId, { ereignis: KLINGEL_EREIGNIS, antwort: KLINGEL_ANTWORT });
    const spaeteAntwort = await agentFragt(srv, callId, "Soll ich noch einmal anrufen?");
    pruefeKlingelAntwort(spaeteAntwort);
    assert.ok(
      !spaeteAntwort.body.answer.includes(EIGENE_FRAGE),
      `die spaete Antwort wird nicht der schon beantworteten eigenen Frage des Agenten zugeordnet (${spaeteAntwort.body.answer})`,
    );
  }));

test("Die vorab gestellte Frage wird in jeder Anrufsprache genannt, mit einem Hinweis in dieser Sprache", { timeout: ZEITGRENZE_MS }, () =>
  mitOffenerKlingelfrage(async (srv) => {
    const texte = new Set();
    for (const sprache of SPRACHEN) {
      const callId = anrufIn(sprache);
      await auftraggeberAntwortet(srv, callId, { ereignis: KLINGEL_EREIGNIS, antwort: KLINGEL_ANTWORT });
      const ergebnis = await agentFragt(srv, callId);
      pruefeKlingelAntwort(ergebnis);
      texte.add(ergebnis.body.answer);
    }
    assert.equal(texte.size, SPRACHEN.length, `jede Sprache hat ihren eigenen Hinweis (${[...texte].join(" | ")})`);
  }, { sprachen: SPRACHEN }));

test("Bleiben mehrere vorab gestellte Fragen bis zur Frist unbeantwortet, erfaehrt der Agent alle", { timeout: ZEITGRENZE_MS }, (t) =>
  mitOffenerKlingelfrage(async (srv) => {
    const callId = anrufIn("de");
    await uhrAnhalten(srv);
    const agent = agentFragt(srv, callId);
    await agentWartetAufKlingelfrage(t, srv, callId);
    await uhrVorstellen(srv, ANTWORTFRIST_MS);

    const { body } = await agent;
    assert.equal(body.status, "timeout", JSON.stringify(body));
    pruefeKlingelfrageGenannt(body, [KLINGEL_FRAGE, ZWEITE_KLINGEL_FRAGE]);
  }, { fragen: [KLINGEL_FRAGE, ZWEITE_KLINGEL_FRAGE] }));

test("Gibt place_call mehrere offene Fragen mit, nennt die Antwort im Gespraech alle", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({
    env: UMGEBUNG,
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }], calls: [] }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  try {
    const auftrag = {
      to: "+4915132235001",
      objective: "Nachrichten des Tages vorlesen",
      opening_sentence: "Ich rufe an, um die Nachrichten des Tages vorzulesen.",
      language: "de",
      context: { open_questions: [KLINGEL_FRAGE, ZWEITE_KLINGEL_FRAGE] },
    };
    const ergebnis = await readToolResult(
      await mcpPost(`${srv.localUrl}/mcp`, null, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "place_call", arguments: auftrag } }),
    );
    const callId = ergebnis.structuredContent?.call_id;
    assert.ok(callId, `Vorbedingung: place_call legt einen Anruf an (${JSON.stringify(ergebnis)})`);
    await initInhaltFuer(srv, { callId });
    await auftraggeberAntwortet(srv, callId, { ereignis: KLINGEL_EREIGNIS, antwort: KLINGEL_ANTWORT });

    pruefeKlingelAntwort(await agentFragt(srv, callId), { fragen: [KLINGEL_FRAGE, ZWEITE_KLINGEL_FRAGE] });

    await beinLegtAuf(srv, callId);
    await srv.warteBis(t, async () => (await gespeicherterAnruf(srv, callId)).status !== "active");
  } finally {
    await srv.stop();
  }
});
