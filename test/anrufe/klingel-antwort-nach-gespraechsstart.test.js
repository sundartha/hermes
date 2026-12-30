import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { TELNYX_TEST_OWNER_NUMBER, mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { makePgTestStore, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { beinLegtAuf, elGewaehlt, initInhaltFuer } from "../gemeinsam/vorspann-fahrzeug.js";
import { KLINGEL_WERKZEUG_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { HALTEZEIT_MS, rundenDerAbfrage } from "../rueckfrage/zusammenfassung-bei-done-anruf.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_PAYMENT_REQUIRED = 402;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = KLINGEL_WERKZEUG_TOKEN;
const OBJECTIVE = "Nachrichten des Tages vorlesen";
const ANLASS_SATZ = "Ich rufe an, um die Nachrichten des Tages vorzulesen.";
const KLINGEL_FRAGE = "Welche konkreten Nachrichten soll ich vorlesen?";
const MELDUNG_A = "Meldung A";
const MELDUNG_B = "Meldung B";
const FRAGE_DES_AGENTEN = "Welche Nachrichten soll ich vorlesen?";
const ZWEITE_FRAGE = "Darf ich auch das Wetter nennen?";
const ANTWORT_IM_GESPRAECH = "Antwort aus dem Gespraech";
const ALTE_KLINGEL_ANTWORT = "Alte Klingel-Antwort";
const ANTWORT_GENAU_ZUR_BINDUNG = "Antwort genau zur Bindung";
const FREMDES_MANDANTEN_TOKEN = "x".repeat(64);
const ANRUF_DAUER_S = 600;

const ANRUF_OHNE_ANTWORTZEIT = "call_7658_ohne_answered_at";
const ANRUF_OHNE_BINDUNGSZEIT = "call_7658_ohne_el_bound_at";
const ANRUF_ANTWORT_ZUR_BINDUNG = "call_7658_antwort_zur_bindung";
const ANRUF_FRAGE_ZUR_BINDUNG = "call_7658_frage_zur_bindung";
const FRAGE_GENAU_ZUR_BINDUNG = "Frage genau zur Bindung";
const ANRUF_FAKTEN_MITTEN_IM_KONTEXT = "call_7658_fakten_mitten_im_kontext";
const FAKT_VOR_DER_KLINGEL_ANTWORT = "Altfakt";
const FAKT_NACH_DER_KLINGEL_ANTWORT = "Spaeterer Fakt";
const POSITION_DER_KLINGEL_ANTWORT_IM_KONTEXT = 1;
const FAKTEN_DER_KLINGEL_ANTWORT = 2;
const ANRUF_DECKE_KLINGEL_ANTWORT = "call_7658_decke_klingel_antwort";
const ANRUF_DECKE_OHNE_KLINGEL_ANTWORT = "call_7658_decke_ohne_klingel_antwort";
const ANRUF_EINGEHEND_KLINGEL_ANTWORT = "call_7658_eingehend_klingel_antwort";
const ANRUF_DECKE_KLINGEL_ANTWORT_OHNE_FAKTEN = "call_7658_decke_klingel_antwort_ohne_fakten";
const UNBEKANNTER_ANRUF = "call_7658_unbekannt";
const SPAETE_KLINGEL_ANTWORT = "Spaete Klingel-Antwort";
const GERISSENE_DECKE_EUR = 99;
const GLEICHZEITIGE_ABRUFE = 6;
const ZUSTELLUNG_DURCH_ANDERE_INSTANZ = "2026-01-01T10:01:00.000Z";
const ZUSTELLUNG_IN_DER_DATENBANK_SETZEN = `UPDATE call SET consults = jsonb_set(consults, '{0,deliveredAt}', to_jsonb($2::text)) WHERE id = $1`;
const gespraechVon = (callId) => `conv_${callId}`;
const ZIELNUMMER_STAMM = "+49151123456";
const ZIELNUMMER_BREITE = 2;
let auftragsNummer = 0;
const naechsteZielnummer = () => `${ZIELNUMMER_STAMM}${String((auftragsNummer += 1)).padStart(ZIELNUMMER_BREITE, "0")}`;

const RUECKFRAGE_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "60000",
  ALLOWED_COUNTRY_CODES: "*",
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  CONSULT_WAIT_MS: "300",
  CONSULT_OPEN_MS: "60000",
  EL_CONSULT_DELIVERY_MS: "3000",
  EL_CONSULT_ACK_MS: "3000",
  EL_CONSULT_ANSWER_MS: "3000",
});

const BINDUNG_IN_DER_VERGANGENHEIT = "2026-01-01T10:00:00.000Z";
const KLINGEL_RUECKFRAGE_GESTELLT = "2026-01-01T09:58:00.000Z";
const KLINGEL_RUECKFRAGE_BEANTWORTET = "2026-01-01T10:00:30.000Z";
const RUECKFRAGE_IM_GESPRAECH_GESTELLT = "2026-01-01T10:00:10.000Z";
const RUECKFRAGE_IM_GESPRAECH_BEANTWORTET = "2026-01-01T10:00:20.000Z";

const beantworteteRueckfrageAusDemGespraech = (askedAt) => ({
  id: "c0",
  seq: 0,
  questions: [FRAGE_DES_AGENTEN],
  status: "answered",
  askedAt,
  answeredAt: RUECKFRAGE_IM_GESPRAECH_BEANTWORTET,
  answeredFacts: 1,
  answeredFactsFrom: 0,
});

const beantworteteKlingelRueckfrage = () => ({
  id: "c0",
  seq: 0,
  questions: [KLINGEL_FRAGE],
  status: "answered",
  askedAt: KLINGEL_RUECKFRAGE_GESTELLT,
  answeredAt: KLINGEL_RUECKFRAGE_BEANTWORTET,
  answeredFacts: 1,
  answeredFactsFrom: 0,
});

const seedAnrufe = () => [
  seedCall({
    id: ANRUF_ANTWORT_ZUR_BINDUNG,
    to: "+4915112349993",
    maxDurationS: ANRUF_DAUER_S,
    answeredAt: null,
    elevenlabsConversationId: gespraechVon(ANRUF_ANTWORT_ZUR_BINDUNG),
    elBoundAt: KLINGEL_RUECKFRAGE_BEANTWORTET,
    context: { key_facts: [ANTWORT_GENAU_ZUR_BINDUNG] },
    consults: [beantworteteKlingelRueckfrage()],
  }),
  seedCall({
    id: ANRUF_OHNE_ANTWORTZEIT,
    to: "+4915112349991",
    maxDurationS: ANRUF_DAUER_S,
    answeredAt: null,
    elevenlabsConversationId: gespraechVon(ANRUF_OHNE_ANTWORTZEIT),
    elBoundAt: BINDUNG_IN_DER_VERGANGENHEIT,
    context: { key_facts: [ANTWORT_IM_GESPRAECH] },
    consults: [beantworteteRueckfrageAusDemGespraech(RUECKFRAGE_IM_GESPRAECH_GESTELLT)],
  }),
  seedCall({
    id: ANRUF_FRAGE_ZUR_BINDUNG,
    to: "+4915112349990",
    maxDurationS: ANRUF_DAUER_S,
    answeredAt: null,
    elevenlabsConversationId: gespraechVon(ANRUF_FRAGE_ZUR_BINDUNG),
    elBoundAt: BINDUNG_IN_DER_VERGANGENHEIT,
    context: { key_facts: [FRAGE_GENAU_ZUR_BINDUNG] },
    consults: [beantworteteRueckfrageAusDemGespraech(BINDUNG_IN_DER_VERGANGENHEIT)],
  }),
  seedCall({
    id: ANRUF_OHNE_BINDUNGSZEIT,
    to: "+4915112349992",
    maxDurationS: ANRUF_DAUER_S,
    answeredAt: null,
    elevenlabsConversationId: gespraechVon(ANRUF_OHNE_BINDUNGSZEIT),
    context: { key_facts: [ALTE_KLINGEL_ANTWORT] },
    consults: [beantworteteKlingelRueckfrage()],
  }),
  seedCall({
    id: ANRUF_FAKTEN_MITTEN_IM_KONTEXT,
    to: "+4915112349989",
    maxDurationS: ANRUF_DAUER_S,
    answeredAt: null,
    elevenlabsConversationId: gespraechVon(ANRUF_FAKTEN_MITTEN_IM_KONTEXT),
    elBoundAt: BINDUNG_IN_DER_VERGANGENHEIT,
    context: { key_facts: [FAKT_VOR_DER_KLINGEL_ANTWORT, MELDUNG_A, MELDUNG_B, FAKT_NACH_DER_KLINGEL_ANTWORT] },
    consults: [
      {
        ...beantworteteKlingelRueckfrage(),
        answeredFactsFrom: POSITION_DER_KLINGEL_ANTWORT_IM_KONTEXT,
        answeredFacts: FAKTEN_DER_KLINGEL_ANTWORT,
      },
    ],
  }),
];

const spaeteKlingelAntwortAm = (overrides) =>
  seedCall({
    maxDurationS: ANRUF_DAUER_S,
    answeredAt: null,
    elevenlabsConversationId: gespraechVon(overrides.id),
    elBoundAt: BINDUNG_IN_DER_VERGANGENHEIT,
    context: { key_facts: [SPAETE_KLINGEL_ANTWORT] },
    consults: [beantworteteKlingelRueckfrage()],
    ...overrides,
  });

const seedAnrufeMitGerissenerDecke = () => [
  spaeteKlingelAntwortAm({ id: ANRUF_DECKE_KLINGEL_ANTWORT, to: "+4915112349994" }),
  seedCall({
    id: ANRUF_DECKE_OHNE_KLINGEL_ANTWORT,
    to: "+4915112349995",
    maxDurationS: ANRUF_DAUER_S,
    answeredAt: null,
    elevenlabsConversationId: gespraechVon(ANRUF_DECKE_OHNE_KLINGEL_ANTWORT),
    elBoundAt: BINDUNG_IN_DER_VERGANGENHEIT,
  }),
  spaeteKlingelAntwortAm({ id: ANRUF_EINGEHEND_KLINGEL_ANTWORT, to: "+4915112349996", direction: "inbound" }),
  spaeteKlingelAntwortAm({
    id: ANRUF_DECKE_KLINGEL_ANTWORT_OHNE_FAKTEN,
    to: "+4915112349997",
    context: { key_facts: [] },
    consults: [{ ...beantworteteKlingelRueckfrage(), answeredFacts: 0 }],
  }),
];

const gerisseneDecke = () => ({
  [BOOTSTRAP_TENANT_ID]: { inputTokens: 0, outputTokens: 0, costEur: GERISSENE_DECKE_EUR, calls: 1 },
});

async function mitServer(env, lauf, { anrufe = seedAnrufe(), usage } = {}) {
  const seed = seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }], calls: anrufe });
  const srv = await starteHermesAufTestdatenbank({
    env,
    seed: usage ? { ...seed, usage } : seed,
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  try {
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

const werkzeug = async (srv, name, args) =>
  readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }));

async function auftragMitKlingelRueckfrage(srv, t) {
  const ergebnis = await werkzeug(srv, "place_call", {
    to: naechsteZielnummer(),
    objective: OBJECTIVE,
    opening_sentence: ANLASS_SATZ,
    language: "de",
    context: { open_questions: [KLINGEL_FRAGE] },
  });
  const callId = ergebnis.structuredContent?.call_id;
  assert.ok(callId, `Vorbedingung: place_call legt einen Anruf an (${JSON.stringify(ergebnis)})`);
  t.after((haken) => legeAuf(srv, callId, haken), { timeout: ZEITGRENZE_MS });
  const rueckfragen = await rueckfragenVon(srv, callId);
  assert.equal(rueckfragen.length, 1, "Vorbedingung: place_call legt die Klingel-Rueckfrage an");
  return { callId, eventId: rueckfragen[0].id };
}

async function anrufBeendet(srv, callId) {
  const stand = await srv.leseSpeicher();
  return stand.calls.find((eintrag) => eintrag.id === callId)?.status !== "active";
}

async function legeAuf(srv, callId, t) {
  await elGewaehlt(srv, callId);
  await beinLegtAuf(srv, callId);
  await beinLegtAuf(srv, callId, { vomElBein: true });
  await srv.warteBis(t, () => anrufBeendet(srv, callId));
}

const beantworte = (srv, { callId, eventId, answers }) => werkzeug(srv, "answer_consult", { call_id: callId, event_id: eventId, answers });

async function rueckfragenVon(srv, callId) {
  const call = (await srv.leseSpeicher()).calls.find((eintrag) => eintrag.id === callId);
  return call?.consults ?? [];
}

async function abruf(srv, { conversationId, question = FRAGE_DES_AGENTEN, token = TOOL_TOKEN, tenantToken }) {
  const koerper = { conversation_id: conversationId, question, ...(tenantToken ? { tenant_token: tenantToken } : {}) };
  const antwort = await abrufMitFrist(`${srv.localUrl}${CONSULT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [TOOL_TOKEN_HEADER]: token },
    body: JSON.stringify(koerper),
  });
  const text = await antwort.text();
  return { status: antwort.status, text, body: text ? JSON.parse(text) : null };
}

async function naechstesEreignis(srv, { callId, nachEreignis }) {
  const antwort = await abrufMitFrist(
    `${srv.localUrl}/mcp`,
    {
      method: "POST",
      headers: { "content-type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify(toolCall("await_call_event", { call_id: callId, after_event_id: nachEreignis })),
    },
  );
  return (await readToolResult(antwort)).structuredContent?.event;
}

async function gebundeneKlingelAntwortNachStart(srv, t) {
  const auftrag = await auftragMitKlingelRueckfrage(srv, t);
  await initInhaltFuer(srv, { callId: auftrag.callId });
  const antwort = await beantworte(srv, { ...auftrag, answers: [MELDUNG_A, MELDUNG_B] });
  assert.equal(antwort.structuredContent?.accepted, true, `Vorbedingung: answer_consult nimmt die Antwort an (${JSON.stringify(antwort)})`);
  return { ...auftrag, conversationId: gespraechVon(auftrag.callId) };
}

const enthaeltKlingelAntwort = (text) => text.includes(MELDUNG_A) || text.includes(MELDUNG_B);

function assertKlingelAntwortZugestellt(ergebnis) {
  assert.equal(ergebnis.status, HTTP_OK, `der Abruf nach dem Gespraechsstart wird mit der spaeten Klingel-Antwort beantwortet (${ergebnis.text})`);
  assert.equal(ergebnis.body.status, "answered", `der Abruf nach dem Gespraechsstart liefert die spaete Klingel-Antwort (${ergebnis.text})`);
  assert.equal(ergebnis.body.reason, null, ergebnis.text);
  assert.ok(ergebnis.body.answer.includes(MELDUNG_A), `die Antwort nennt ${MELDUNG_A} (${ergebnis.text})`);
  assert.ok(ergebnis.body.answer.includes(MELDUNG_B), `die Antwort nennt ${MELDUNG_B} (${ergebnis.text})`);
}

test("Klingel-Antwort nach dem Gespraechsstart mit offenen Rueckfrage-Toren", async (ctx) => {
  await mitServer({ ...RUECKFRAGE_ENV, IN_CALL_CONSULT_ENABLED: "true" }, async (srv) => {
    await ctx.test("K7: ein Abruf mit falschem Werkzeug-Token wird abgelehnt, und die spaete Klingel-Antwort bleibt fuer den echten Abruf", async (t) => {
      const { conversationId } = await gebundeneKlingelAntwortNachStart(srv, t);

      const fremd = await abruf(srv, { conversationId, token: "falsches-werkzeug-token" });

      assert.equal(fremd.status, HTTP_FORBIDDEN, fremd.text);
      assert.ok(!enthaeltKlingelAntwort(fremd.text), fremd.text);
      assertKlingelAntwortZugestellt(await abruf(srv, { conversationId }));
    });

    await ctx.test("K7: ein Abruf fuer ein unbekanntes Gespraech findet keinen Anruf, und die spaete Klingel-Antwort bleibt fuer den echten Abruf", async (t) => {
      const { conversationId } = await gebundeneKlingelAntwortNachStart(srv, t);

      const fremd = await abruf(srv, { conversationId: "conv_7658_unbekannt" });

      assert.equal(fremd.status, HTTP_NOT_FOUND, fremd.text);
      assert.deepEqual(fremd.body, { error: "kein_laufender_anruf" });
      assertKlingelAntwortZugestellt(await abruf(srv, { conversationId }));
    });

    await ctx.test("K7: ein Abruf mit dem Token eines anderen Mandanten findet keinen Anruf, und die spaete Klingel-Antwort bleibt fuer den echten Abruf", async (t) => {
      const { conversationId } = await gebundeneKlingelAntwortNachStart(srv, t);

      const fremd = await abruf(srv, { conversationId, tenantToken: FREMDES_MANDANTEN_TOKEN });

      assert.equal(fremd.status, HTTP_NOT_FOUND, fremd.text);
      assert.deepEqual(fremd.body, { error: "kein_laufender_anruf" });
      assertKlingelAntwortZugestellt(await abruf(srv, { conversationId }));
    });

    await ctx.test("K1: der Abruf nach dem Gespraechsstart holt die spaete Klingel-Antwort, ohne eine neue Rueckfrage zu stellen", async (t) => {
      const { callId, conversationId } = await gebundeneKlingelAntwortNachStart(srv, t);

      assertKlingelAntwortZugestellt(await abruf(srv, { conversationId }));

      assert.equal((await rueckfragenVon(srv, callId)).length, 1);
    });

    await ctx.test("K2: die Klingel-Antwort wird genau einmal zugestellt, der zweite Abruf stellt wie heute eine neue Rueckfrage", async (t) => {
      const { callId, conversationId } = await gebundeneKlingelAntwortNachStart(srv, t);
      assertKlingelAntwortZugestellt(await abruf(srv, { conversationId }));

      const zweiter = await abruf(srv, { conversationId, question: ZWEITE_FRAGE });
      assert.equal(zweiter.status, HTTP_OK, zweiter.text);
      assert.notEqual(zweiter.body.status, "answered", zweiter.text);
      assert.ok(!enthaeltKlingelAntwort(zweiter.text), `die Klingel-Antwort kommt kein zweites Mal (${zweiter.text})`);
      const rueckfragen = await rueckfragenVon(srv, callId);
      assert.equal(rueckfragen.length, 2, "der zweite Abruf stellt seine Frage als neue Rueckfrage");
      assert.deepEqual(rueckfragen[1].questions, [ZWEITE_FRAGE]);
    });

    await ctx.test("K3: eine Klingel-Antwort vor dem Init steht im background und kommt beim ersten Abruf nicht noch einmal", async (t) => {
      const auftrag = await auftragMitKlingelRueckfrage(srv, t);
      await beantworte(srv, { ...auftrag, answers: [MELDUNG_A, MELDUNG_B] });
      const init = await initInhaltFuer(srv, { callId: auftrag.callId });
      const hintergrund = init.dynamic_variables.background;
      assert.ok(hintergrund.includes(MELDUNG_A) && hintergrund.includes(MELDUNG_B), hintergrund);

      const erster = await abruf(srv, { conversationId: gespraechVon(auftrag.callId) });
      assert.equal(erster.status, HTTP_OK, erster.text);
      assert.ok(!enthaeltKlingelAntwort(erster.text), erster.text);
      const rueckfragen = await rueckfragenVon(srv, auftrag.callId);
      assert.equal(rueckfragen.length, 2, "der erste Abruf laeuft wie heute und stellt eine neue Rueckfrage");
    });

    await ctx.test("K4: ohne elBoundAt am Anruf gibt es keine Klingel-Antwort zuzustellen", async () => {
      const ergebnis = await abruf(srv, { conversationId: gespraechVon(ANRUF_OHNE_BINDUNGSZEIT) });
      assert.equal(ergebnis.status, HTTP_OK, ergebnis.text);
      assert.ok(!ergebnis.text.includes(ALTE_KLINGEL_ANTWORT), ergebnis.text);
      assert.equal((await rueckfragenVon(srv, ANRUF_OHNE_BINDUNGSZEIT)).length, 2);
    });

    await ctx.test("K1: eine Klingel-Antwort genau zum Zeitpunkt der Bindung liefert der naechste Abruf", async () => {
      const ergebnis = await abruf(srv, { conversationId: gespraechVon(ANRUF_ANTWORT_ZUR_BINDUNG) });
      assert.equal(ergebnis.status, HTTP_OK, ergebnis.text);
      assert.equal(ergebnis.body.status, "answered", `eine Antwort nicht vor elBoundAt wird beim Abruf zugestellt (${ergebnis.text})`);
      assert.ok(ergebnis.body.answer.includes(ANTWORT_GENAU_ZUR_BINDUNG), `der Abruf liefert die Klingel-Antwort (${ergebnis.text})`);
      assert.ok(ergebnis.body.answer.includes(KLINGEL_FRAGE), `der Abruf nennt die Klingelfrage, zu der die Antwort gehoert (${ergebnis.text})`);
      assert.equal((await rueckfragenVon(srv, ANRUF_ANTWORT_ZUR_BINDUNG)).length, 1, "der Abruf stellt keine neue Rueckfrage");
    });
  });
});

test("K1: hat der Agent die spaete Klingel-Antwort geholt, wartet await_call_event die Haltezeit von 22 s ab und meldet dem Assistenten none", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer({ ...RUECKFRAGE_ENV, IN_CALL_CONSULT_ENABLED: "true" }, async (srv) => {
    const { callId, eventId, conversationId } = await gebundeneKlingelAntwortNachStart(srv, { after: () => {} });
    assertKlingelAntwortZugestellt(await abruf(srv, { conversationId }));
    await uhrAnhalten(srv);
    const runden = await rundenDerAbfrage(srv, callId);

    const ereignis = naechstesEreignis(srv, { callId, nachEreignis: eventId });
    await runden.abwarten(t, 2);
    await uhrVorstellen(srv, HALTEZEIT_MS);

    assert.equal(await ereignis, "none");
  });
});

test("Klingel-Antwort nach dem Gespraechsstart ohne Rueckfragen im Gespraech (IN_CALL_CONSULT_ENABLED aus)", async (ctx) => {
  await mitServer({ ...RUECKFRAGE_ENV, IN_CALL_CONSULT_ENABLED: "false" }, async (srv) => {
    await ctx.test("K1: der Abruf liefert die spaete Klingel-Antwort trotzdem", async (t) => {
      const { callId, conversationId } = await gebundeneKlingelAntwortNachStart(srv, t);
      assertKlingelAntwortZugestellt(await abruf(srv, { conversationId }));
      assert.equal((await rueckfragenVon(srv, callId)).length, 1);
    });

    await ctx.test("K2: nach der einmaligen Zustellung lehnt der naechste Abruf wie heute mit kein_laufender_anruf ab", async (t) => {
      const { conversationId } = await gebundeneKlingelAntwortNachStart(srv, t);
      assertKlingelAntwortZugestellt(await abruf(srv, { conversationId }));
      const zweiter = await abruf(srv, { conversationId });
      assert.equal(zweiter.status, HTTP_NOT_FOUND, zweiter.text);
      assert.deepEqual(zweiter.body, { error: "kein_laufender_anruf" });
    });

    await ctx.test("K2: gleichzeitige Abrufe nach der spaeten Klingel-Antwort, genau einer bekommt sie, die anderen werden wie heute abgelehnt", async (t) => {
      const { callId, conversationId } = await gebundeneKlingelAntwortNachStart(srv, t);
      const ergebnisse = await Promise.all(Array.from({ length: GLEICHZEITIGE_ABRUFE }, () => abruf(srv, { conversationId })));

      const beantwortet = ergebnisse.filter((ergebnis) => ergebnis.status === HTTP_OK);
      assert.equal(beantwortet.length, 1, `genau ein Abruf bekommt die Klingel-Antwort (${ergebnisse.map((e) => e.text).join(" | ")})`);
      assertKlingelAntwortZugestellt(beantwortet[0]);
      for (const abgelehnt of ergebnisse.filter((ergebnis) => ergebnis.status !== HTTP_OK)) {
        assert.equal(abgelehnt.status, HTTP_NOT_FOUND, `jeder andere Abruf wird wie heute abgelehnt (${abgelehnt.text})`);
        assert.deepEqual(abgelehnt.body, { error: "kein_laufender_anruf" });
      }
      assert.equal((await rueckfragenVon(srv, callId)).length, 1);
    });

    await ctx.test("K4: ohne answeredAt am Anruf kommt die schon zurueckgegebene Antwort einer Rueckfrage aus dem Gespraech nicht noch einmal", async () => {
      const ergebnis = await abruf(srv, { conversationId: gespraechVon(ANRUF_OHNE_ANTWORTZEIT) });
      assert.equal(ergebnis.status, HTTP_NOT_FOUND, `die Antwort aus dem Gespraech kommt kein zweites Mal, der Abruf laeuft wie heute (${ergebnis.text})`);
      assert.deepEqual(ergebnis.body, { error: "kein_laufender_anruf" });
      assert.ok(!ergebnis.text.includes(ANTWORT_IM_GESPRAECH), ergebnis.text);
      const rueckfragen = await rueckfragenVon(srv, ANRUF_OHNE_ANTWORTZEIT);
      assert.equal(rueckfragen.length, 1, "es entsteht keine neue Rueckfrage");
      assert.ok(!rueckfragen[0].deliveredAt, "die Rueckfrage aus dem Gespraech wird nicht als Klingel-Antwort zugestellt");
    });

    await ctx.test("K4: eine Rueckfrage, die genau zur Bindung gestellt wurde, ist keine Klingel-Rueckfrage", async () => {
      const ergebnis = await abruf(srv, { conversationId: gespraechVon(ANRUF_FRAGE_ZUR_BINDUNG) });
      assert.equal(ergebnis.status, HTTP_NOT_FOUND, `eine Rueckfrage mit askedAt gleich elBoundAt wird nicht als Klingel-Antwort zugestellt (${ergebnis.text})`);
      assert.deepEqual(ergebnis.body, { error: "kein_laufender_anruf" });
      assert.ok(!ergebnis.text.includes(FRAGE_GENAU_ZUR_BINDUNG), ergebnis.text);
      const rueckfragen = await rueckfragenVon(srv, ANRUF_FRAGE_ZUR_BINDUNG);
      assert.equal(rueckfragen.length, 1, "es entsteht keine neue Rueckfrage");
      assert.ok(!rueckfragen[0].deliveredAt, "die Rueckfrage genau zur Bindung gilt nicht als zugestellt");
    });

    await ctx.test("K1: der Abruf liefert nur die Fakten der Klingel-Antwort, nicht die uebrigen Fakten des Auftrags", async () => {
      const ergebnis = await abruf(srv, { conversationId: gespraechVon(ANRUF_FAKTEN_MITTEN_IM_KONTEXT) });
      assertKlingelAntwortZugestellt(ergebnis);
      assert.ok(!ergebnis.text.includes(FAKT_VOR_DER_KLINGEL_ANTWORT), `der Abruf liefert keinen Fakt, der vor der Klingel-Antwort im Auftrag stand (${ergebnis.text})`);
      assert.ok(!ergebnis.text.includes(FAKT_NACH_DER_KLINGEL_ANTWORT), `der Abruf liefert keinen Fakt, der nach der Klingel-Antwort in den Auftrag kam (${ergebnis.text})`);
      assert.equal((await rueckfragenVon(srv, ANRUF_FAKTEN_MITTEN_IM_KONTEXT)).length, 1, "der Abruf stellt keine neue Rueckfrage");
    });

    await ctx.test("K2: hat eine andere Instanz die spaete Klingel-Antwort schon zugestellt, lehnt der Abruf wie heute ab, ohne leere Antwort", async (t) => {
      const { callId, conversationId } = await gebundeneKlingelAntwortNachStart(srv, t);
      await srv.sql(ZUSTELLUNG_IN_DER_DATENBANK_SETZEN, [callId, ZUSTELLUNG_DURCH_ANDERE_INSTANZ]);

      const ergebnis = await abruf(srv, { conversationId });
      assert.equal(ergebnis.status, HTTP_NOT_FOUND, `eine schon zugestellte Klingel-Antwort wird nicht noch einmal beantwortet (${ergebnis.text})`);
      assert.deepEqual(ergebnis.body, { error: "kein_laufender_anruf" });
      assert.equal((await rueckfragenVon(srv, callId)).length, 1);
    });
  });
});

test("Klingel-Antwort nach dem Gespraechsstart: nach einem Neustart des Dienstes bleibt sie zugestellt", async () => {
  const seed = seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }], calls: [] });
  let srv = await starteHermesAufTestdatenbank({ env: { ...RUECKFRAGE_ENV, IN_CALL_CONSULT_ENABLED: "false" }, seed, ownerNumber: TELNYX_TEST_OWNER_NUMBER });
  try {
    const auftrag = await auftragMitKlingelRueckfrage(srv, { after: () => {} });
    await initInhaltFuer(srv, { callId: auftrag.callId });
    await beantworte(srv, { ...auftrag, answers: [MELDUNG_A, MELDUNG_B] });
    const conversationId = gespraechVon(auftrag.callId);
    assertKlingelAntwortZugestellt(await abruf(srv, { conversationId }));

    srv = await srv.neustart();

    const nachNeustart = await abruf(srv, { conversationId });
    assert.equal(nachNeustart.status, HTTP_NOT_FOUND, `nach dem Neustart kommt die schon zugestellte Klingel-Antwort nicht noch einmal (${nachNeustart.text})`);
    assert.ok(!enthaeltKlingelAntwort(nachNeustart.text), nachNeustart.text);
    const rueckfragen = await rueckfragenVon(srv, auftrag.callId);
    assert.equal(rueckfragen.length, 1);
    assert.ok(rueckfragen[0].deliveredAt, "die Zustellung ist nach dem Neustart noch gespeichert");
  } finally {
    await srv.stop();
  }
});

function ablehnungsZeilen(srv, muster) {
  const zeilen = srv.stdout.split("\n");
  return zeilen.filter((zeile) => muster.test(zeile)).length;
}
const KOSTENDECKE_ABGELEHNT = /\[el-consult\] abgelehnt grund=budget_tenant/;
const kanalAbgelehnt = (callId) => new RegExp(`\\[el-consult\\] abgelehnt grund=kanal_nicht_freigegeben call=${callId}`);

test("Klingel-Antwort nach dem Gespraechsstart bei gerissener Kostendecke (IN_CALL_CONSULT_ENABLED aus)", async (ctx) => {
  await mitServer({ ...RUECKFRAGE_ENV, IN_CALL_CONSULT_ENABLED: "false" }, async (srv) => {
    await ctx.test("Kostendecke: auch bei gerissener Decke wird die spaete Klingel-Antwort zugestellt und nie mit 402 abgelehnt", { timeout: ZEITGRENZE_MS }, async () => {
      const ergebnis = await abruf(srv, { conversationId: gespraechVon(ANRUF_DECKE_KLINGEL_ANTWORT) });
      assert.notEqual(ergebnis.status, HTTP_PAYMENT_REQUIRED, `ein ElevenLabs-Werkzeug antwortet nie 402 wegen der Kostendecke, die Minuten-Wache beendet den Anruf (${ergebnis.text})`);
      assert.equal(ergebnis.status, HTTP_OK, `die spaete Klingel-Antwort wird trotz gerissener Decke zugestellt (${ergebnis.text})`);
      assert.equal(ergebnis.body.status, "answered", ergebnis.text);
      assert.ok(ergebnis.text.includes(SPAETE_KLINGEL_ANTWORT), ergebnis.text);
      assert.equal(ablehnungsZeilen(srv, KOSTENDECKE_ABGELEHNT), 0, `kein Abruf wird wegen der Kostendecke abgelehnt:\n${srv.stdout}`);

      const rueckfragen = await rueckfragenVon(srv, ANRUF_DECKE_KLINGEL_ANTWORT);
      assert.equal(rueckfragen.length, 1, "es entsteht keine neue Rueckfrage");
      assert.ok(rueckfragen[0].deliveredAt, "die zugestellte Klingel-Antwort gilt als zugestellt");
    });

    await ctx.test("Kostendecke: ein ausgehender Anruf ohne spaete Klingel-Antwort wird wie heute mit kein_laufender_anruf abgelehnt", async () => {
      const ergebnis = await abruf(srv, { conversationId: gespraechVon(ANRUF_DECKE_OHNE_KLINGEL_ANTWORT) });
      assert.equal(ergebnis.status, HTTP_NOT_FOUND, `ohne zustellbare Klingel-Antwort laeuft der heutige Weg (${ergebnis.text})`);
      assert.deepEqual(ergebnis.body, { error: "kein_laufender_anruf" });
    });

    await ctx.test("eingehender Anruf: eine Klingel-Antwort wird nur bei ausgehenden Anrufen zugestellt", async () => {
      const ergebnis = await abruf(srv, { conversationId: gespraechVon(ANRUF_EINGEHEND_KLINGEL_ANTWORT) });
      assert.equal(ergebnis.status, HTTP_NOT_FOUND, `ein eingehender Anruf laeuft wie heute (${ergebnis.text})`);
      assert.deepEqual(ergebnis.body, { error: "kein_laufender_anruf" });
      assert.ok(!ergebnis.text.includes(SPAETE_KLINGEL_ANTWORT), ergebnis.text);
      const rueckfragen = await rueckfragenVon(srv, ANRUF_EINGEHEND_KLINGEL_ANTWORT);
      assert.ok(!rueckfragen[0].deliveredAt, "beim eingehenden Anruf wird nichts zugestellt");
    });

    await ctx.test("K3: eine spaete Klingel-Antwort ohne uebernommene Fakten wird nie zugestellt, der Abruf laeuft trotz gerissener Decke wie heute", { timeout: ZEITGRENZE_MS }, async (t) => {
      const ablehnungenVorher = ablehnungsZeilen(srv, KOSTENDECKE_ABGELEHNT);
      const ergebnis = await abruf(srv, { conversationId: gespraechVon(ANRUF_DECKE_KLINGEL_ANTWORT_OHNE_FAKTEN) });
      assert.equal(ergebnis.status, HTTP_NOT_FOUND, `ohne Fakten gibt es keine zustellbare Klingel-Antwort, der heutige Weg lehnt ab (${ergebnis.text})`);
      assert.deepEqual(ergebnis.body, { error: "kein_laufender_anruf" });
      await srv.warteBis(t, () => kanalAbgelehnt(ANRUF_DECKE_KLINGEL_ANTWORT_OHNE_FAKTEN).test(srv.stdout));
      assert.equal(ablehnungsZeilen(srv, KOSTENDECKE_ABGELEHNT), ablehnungenVorher, `ohne zustellbare Klingel-Antwort kommt der Abruf nicht in die Kostenpruefung:\n${srv.stdout}`);
      const rueckfragen = await rueckfragenVon(srv, ANRUF_DECKE_KLINGEL_ANTWORT_OHNE_FAKTEN);
      assert.equal(rueckfragen.length, 1, "es entsteht keine neue Rueckfrage");
      assert.ok(!rueckfragen[0].deliveredAt, "eine Klingel-Antwort ohne Fakten gilt nie als zugestellt");
    });
  }, { anrufe: seedAnrufeMitGerissenerDecke(), usage: gerisseneDecke() });
});

test("Speicher: ohne Anruf gibt es keine Klingel-Antwort zuzustellen", async () => {
  const { store } = await makePgTestStore();
  const ergebnis = await store.takeLateOpeningAnswer(UNBEKANNTER_ANRUF);
  assert.deepEqual(ergebnis.facts, [], "ein unbekannter Anruf liefert keine Fakten und wirft nicht");
  assert.equal(ergebnis.changed, false, "ein unbekannter Anruf aendert nichts am Zustand");
});
