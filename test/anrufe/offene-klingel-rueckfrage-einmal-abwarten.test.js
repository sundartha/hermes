import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { TELNYX_TEST_OWNER_NUMBER, mcpPost, readToolResult, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { beinLegtAuf, elGewaehlt, initInhaltFuer } from "../gemeinsam/vorspann-fahrzeug.js";
import { KLINGEL_WERKZEUG_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";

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
const FREMDES_MANDANTEN_TOKEN = "x".repeat(64);
const { turnControl: DEUTSCHE_STEUERTEXTE } = LOCALES.de.prompt;
const FRIST_TIMEOUT_TEXT = DEUTSCHE_STEUERTEXTE.consultTimeout;

const ANTWORTFRIST_LANG_MS = 15_000;
const ANTWORTFRIST_KURZ_MS = 1_500;
const STUFENFRIST_MS = 3_000;
const ZWISCHEN_AUFTRAG_UND_GESPRAECH_MS = 1_000;
const ANRUF_DAUER_S = 600;
const GERISSENE_DECKE_EUR = 99;

const ZIELNUMMER_STAMM = "+49151223456";
const ZIELNUMMER_BREITE = 2;
let auftragsNummer = 0;
const naechsteZielnummer = () => `${ZIELNUMMER_STAMM}${String((auftragsNummer += 1)).padStart(ZIELNUMMER_BREITE, "0")}`;
const gespraechVon = (callId) => `conv_${callId}`;

const ANRUF_DECKE_OFFENE_KLINGEL = "call_7658_h2_decke_offene_klingel";
const ANRUF_EINGEHEND_OFFENE_KLINGEL = "call_7658_h2_eingehend_offene_klingel";
const ANRUF_OHNE_RUECKFRAGERECHT = "call_8518_klingel_ohne_rueckfragerecht";
const ANRUF_MIT_RUECKFRAGERECHT = "call_8518_klingel_mit_rueckfragerecht";
const MANDANT_OHNE_RUECKFRAGERECHT = "tenant_8518_ohne_rueckfragerecht";
const MANDANT_MIT_RUECKFRAGERECHT = "tenant_8518_mit_rueckfragerecht";
const BINDUNG_IN_DER_VERGANGENHEIT = "2026-01-01T10:00:00.000Z";
const KLINGEL_RUECKFRAGE_GESTELLT = "2026-01-01T09:58:00.000Z";

const rueckfrageEnv = ({ antwortfristMs, imGespraech }) => ({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "60000",
  ALLOWED_COUNTRY_CODES: "*",
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  CONSULT_WAIT_MS: "300",
  CONSULT_OPEN_MS: "120000",
  EL_CONSULT_DELIVERY_MS: String(STUFENFRIST_MS),
  EL_CONSULT_ACK_MS: String(STUFENFRIST_MS),
  EL_CONSULT_ANSWER_MS: String(antwortfristMs),
  IN_CALL_CONSULT_ENABLED: imGespraech ? "true" : "false",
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

const offeneKlingelAm = (overrides) =>
  seedCall({
    maxDurationS: ANRUF_DAUER_S,
    answeredAt: null,
    elevenlabsConversationId: gespraechVon(overrides.id),
    elBoundAt: BINDUNG_IN_DER_VERGANGENHEIT,
    context: { key_facts: [] },
    consults: [offeneKlingelRueckfrage()],
    ...overrides,
  });

const KLINGEL_RUECKFRAGE_OEFFNEN_SQL = "UPDATE call SET consults = $1::jsonb WHERE id = ANY($2) RETURNING id";

async function oeffneGeseedeteKlingelRueckfragen(srv, anrufe) {
  if (!anrufe.length) return;
  const ids = anrufe.map((anruf) => anruf.id);
  const { rows } = await srv.sql(KLINGEL_RUECKFRAGE_OEFFNEN_SQL, [JSON.stringify([offeneKlingelRueckfrage()]), ids]);
  assert.equal(rows.length, ids.length, "Vorbedingung: die geseedeten Anrufe tragen nach dem Start ihre offene Klingel-Rueckfrage");
}

async function mitServer(env, lauf, { anrufe = [], usage, mandanten = [], profiles = {} } = {}) {
  const seed = seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }, ...mandanten], calls: anrufe, profiles });
  const srv = await starteHermesAufTestdatenbank({ env, seed: usage ? { ...seed, usage } : seed, ownerNumber: TELNYX_TEST_OWNER_NUMBER });
  try {
    await oeffneGeseedeteKlingelRueckfragen(srv, anrufe);
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

const werkzeug = async (srv, name, args) =>
  readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }));

async function rueckfragenVon(srv, callId) {
  const call = (await srv.leseSpeicher()).calls.find((eintrag) => eintrag.id === callId);
  return call?.consults ?? [];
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

async function gebundeneOffeneKlingelRueckfrage(srv, t, vorDemAbheben = async () => {}) {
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
  await vorDemAbheben();
  await initInhaltFuer(srv, { callId });
  return { callId, eventId: rueckfragen[0].id, conversationId: gespraechVon(callId) };
}

async function beantworte(srv, { callId, eventId }) {
  const antwort = await werkzeug(srv, "answer_consult", { call_id: callId, event_id: eventId, answers: [MELDUNG_A, MELDUNG_B] });
  assert.equal(antwort.structuredContent?.accepted, true, `Vorbedingung: answer_consult nimmt die Antwort an (${JSON.stringify(antwort)})`);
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

async function bisAufKlingelRueckfrageGewartetWird(srv, callId, t) {
  const gewartet = await srv.warteBis(
    t,
    async () => Boolean((await rueckfragenVon(srv, callId))[0]?.openingAwaitedAt),
  ).then(() => true, () => false);
  assert.ok(gewartet, "der erste Abruf wartet auf die offene Klingel-Rueckfrage, statt eine neue Rueckfrage zu stellen");
}

const FRAGE_GESTELLT = "[consult-raised] gestellt";
const GEMEINSAME_ABFRAGE = /\bxmin\b/;

async function abrufBisZurAntwortfrist(srv, t, { callId, antwortfristMs }) {
  const wartet = await srv.anfragen.zaehlen(GEMEINSAME_ABFRAGE, callId);
  const abgerufen = abruf(srv, { conversationId: gespraechVon(callId) });
  await bisAufKlingelRueckfrageGewartetWird(srv, callId, t);
  await srv.warteBis(t, async () => (await srv.anfragen.gezaehlt(wartet)) > 0);
  await uhrVorstellen(srv, antwortfristMs);
  return abgerufen;
}

const enthaeltKlingelAntwort = (text) => text.includes(MELDUNG_A) || text.includes(MELDUNG_B);

function assertKlingelAntwortGeliefert(ergebnis) {
  assert.equal(ergebnis.status, HTTP_OK, `der Abruf wartet auf die offene Klingel-Rueckfrage und liefert ihre Antwort (${ergebnis.text})`);
  assert.equal(ergebnis.body.status, "answered", `der wartende Abruf liefert die Antwort der Klingel-Rueckfrage (${ergebnis.text})`);
  assert.equal(ergebnis.body.reason, null, ergebnis.text);
  assert.ok(ergebnis.body.answer.includes(MELDUNG_A), `die Antwort nennt ${MELDUNG_A} (${ergebnis.text})`);
  assert.ok(ergebnis.body.answer.includes(MELDUNG_B), `die Antwort nennt ${MELDUNG_B} (${ergebnis.text})`);
}

function assertFristAbgelaufen(ergebnis) {
  assert.equal(ergebnis.status, HTTP_OK, ergebnis.text);
  assert.equal(ergebnis.body.status, "timeout", `ohne Antwort endet das Warten auf die Klingel-Rueckfrage wie heute mit timeout (${ergebnis.text})`);
  assert.ok(ergebnis.body.answer.includes(FRIST_TIMEOUT_TEXT), `ohne Antwort kommt der Text bei Fristablauf (${ergebnis.text})`);
  assert.ok(ergebnis.body.answer.includes(KLINGEL_FRAGE), `der Agent erfaehrt, welche Klingelfrage unbeantwortet blieb (${ergebnis.text})`);
}

function assertWieHeuteAbgelehnt(ergebnis) {
  assert.equal(ergebnis.status, HTTP_NOT_FOUND, `der Abruf laeuft wie heute und wird abgelehnt (${ergebnis.text})`);
  assert.deepEqual(ergebnis.body, { error: "kein_laufender_anruf" });
}

test("offene Klingel-Rueckfrage mit langer Antwortfrist, ohne Rueckfragen im Gespraech", async (ctx) => {
  await mitServer(rueckfrageEnv({ antwortfristMs: ANTWORTFRIST_LANG_MS, imGespraech: false }), async (srv) => {
    await ctx.test("K5: der erste Abruf stellt keine neue Rueckfrage, wartet auf die Klingel-Rueckfrage und liefert die Antwort aus der Frist", { timeout: ZEITGRENZE_MS }, async (t) => {
      const auftrag = await gebundeneOffeneKlingelRueckfrage(srv, t);
      const ersterAbruf = abruf(srv, { conversationId: auftrag.conversationId });
      await bisAufKlingelRueckfrageGewartetWird(srv, auftrag.callId, t);
      await beantworte(srv, auftrag);

      assertKlingelAntwortGeliefert(await ersterAbruf);
      const rueckfragen = await rueckfragenVon(srv, auftrag.callId);
      assert.equal(rueckfragen.length, 1, "der wartende Abruf stellt keine neue Rueckfrage");
      assert.ok(rueckfragen[0].deliveredAt, "die gelieferte Klingel-Antwort gilt als zugestellt");

      assertWieHeuteAbgelehnt(await abruf(srv, { conversationId: auftrag.conversationId }));
    });

    await ctx.test("K6: ein zweiter Abruf waehrend des Wartens laeuft wie heute, die spaetere Antwort bekommt der wartende Abruf genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
      const auftrag = await gebundeneOffeneKlingelRueckfrage(srv, t);
      const ersterAbruf = abruf(srv, { conversationId: auftrag.conversationId });
      await bisAufKlingelRueckfrageGewartetWird(srv, auftrag.callId, t);

      const zweiter = await abruf(srv, { conversationId: auftrag.conversationId, question: ZWEITE_FRAGE });
      assertWieHeuteAbgelehnt(zweiter);

      await beantworte(srv, auftrag);
      assertKlingelAntwortGeliefert(await ersterAbruf);
      assert.equal((await rueckfragenVon(srv, auftrag.callId)).length, 1);
      const dritter = await abruf(srv, { conversationId: auftrag.conversationId });
      assertWieHeuteAbgelehnt(dritter);
      assert.ok(!enthaeltKlingelAntwort(dritter.text), dritter.text);
    });

    await ctx.test("K7: fremde Abrufe bekommen nichts und verbrauchen das einmalige Warten nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
      const auftrag = await gebundeneOffeneKlingelRueckfrage(srv, t);

      const ohneToken = await abruf(srv, { conversationId: auftrag.conversationId, token: "falsches-werkzeug-token" });
      assert.equal(ohneToken.status, HTTP_FORBIDDEN, ohneToken.text);
      assertWieHeuteAbgelehnt(await abruf(srv, { conversationId: "conv_7658_h2_unbekannt" }));
      assertWieHeuteAbgelehnt(await abruf(srv, { conversationId: auftrag.conversationId, tenantToken: FREMDES_MANDANTEN_TOKEN }));
      assert.ok(!(await rueckfragenVon(srv, auftrag.callId))[0].openingAwaitedAt, "fremde Abrufe verbrauchen das Warten nicht");

      const echterAbruf = abruf(srv, { conversationId: auftrag.conversationId });
      await bisAufKlingelRueckfrageGewartetWird(srv, auftrag.callId, t);
      await beantworte(srv, auftrag);
      assertKlingelAntwortGeliefert(await echterAbruf);
      assert.equal((await rueckfragenVon(srv, auftrag.callId)).length, 1);
    });
  });
});

test("offene Klingel-Rueckfrage mit langer Antwortfrist und Rueckfragen im Gespraech", async (ctx) => {
  await mitServer(rueckfrageEnv({ antwortfristMs: ANTWORTFRIST_LANG_MS, imGespraech: true }), async (srv) => {
    await ctx.test("K6: ein zweiter Abruf waehrend des Wartens stellt wie heute seine Frage als neue Rueckfrage und blockiert nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
      const auftrag = await gebundeneOffeneKlingelRueckfrage(srv, t);
      const ersterAbruf = abruf(srv, { conversationId: auftrag.conversationId });
      await bisAufKlingelRueckfrageGewartetWird(srv, auftrag.callId, t);

      const zweiterAbruf = abruf(srv, { conversationId: auftrag.conversationId, question: ZWEITE_FRAGE });
      await srv.warteBis(t, async () => (await rueckfragenVon(srv, auftrag.callId)).length === 2);
      const rueckfragen = await rueckfragenVon(srv, auftrag.callId);
      assert.deepEqual(rueckfragen[1].questions, [ZWEITE_FRAGE], "der zweite Abruf stellt seine eigene Frage");

      await beantworte(srv, auftrag);
      assertKlingelAntwortGeliefert(await ersterAbruf);
      const zweiter = await zweiterAbruf;
      assert.equal(zweiter.status, HTTP_OK, zweiter.text);
      assert.ok(!enthaeltKlingelAntwort(zweiter.text), `der zweite Abruf bekommt die Klingel-Antwort nicht (${zweiter.text})`);
    });
  });
});

test("offene Klingel-Rueckfrage mit kurzer Antwortfrist, ohne Rueckfragen im Gespraech", async (ctx) => {
  await mitServer(rueckfrageEnv({ antwortfristMs: ANTWORTFRIST_KURZ_MS, imGespraech: false }), async (srv) => {
    await uhrAnhalten(srv);
    await ctx.test("K5+K6: ohne Antwort endet das Warten mit timeout, die Klingel-Rueckfrage bleibt offen, der naechste Abruf laeuft wie heute, die spaete Antwort kommt genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
      const auftrag = await gebundeneOffeneKlingelRueckfrage(srv, t, () => uhrVorstellen(srv, ZWISCHEN_AUFTRAG_UND_GESPRAECH_MS));

      assertFristAbgelaufen(await abrufBisZurAntwortfrist(srv, t, { callId: auftrag.callId, antwortfristMs: ANTWORTFRIST_KURZ_MS }));
      const nachFrist = await rueckfragenVon(srv, auftrag.callId);
      assert.equal(nachFrist.length, 1, "das Warten stellt keine neue Rueckfrage");
      assert.equal(nachFrist[0].status, "open", "die Klingel-Rueckfrage bleibt nach Fristablauf offen");

      assertWieHeuteAbgelehnt(await abruf(srv, { conversationId: auftrag.conversationId }));

      await beantworte(srv, auftrag);
      const nachAntwort = await abruf(srv, { conversationId: auftrag.conversationId });
      assert.equal(nachAntwort.status, HTTP_OK, nachAntwort.text);
      assert.equal(nachAntwort.body.status, "answered", `die spaete Antwort liefert der naechste Abruf (${nachAntwort.text})`);
      assert.ok(nachAntwort.body.answer.includes(MELDUNG_A) && nachAntwort.body.answer.includes(MELDUNG_B), nachAntwort.text);
      assertWieHeuteAbgelehnt(await abruf(srv, { conversationId: auftrag.conversationId }));
      assert.equal((await rueckfragenVon(srv, auftrag.callId)).length, 1);
    });
  });
});

test("offene Klingel-Rueckfrage mit kurzer Antwortfrist und Rueckfragen im Gespraech", async (ctx) => {
  await mitServer(rueckfrageEnv({ antwortfristMs: ANTWORTFRIST_KURZ_MS, imGespraech: true }), async (srv) => {
    await uhrAnhalten(srv);
    await ctx.test("K6: nach dem Fristablauf stellt der naechste Abruf wie heute seine Frage als neue Rueckfrage", { timeout: ZEITGRENZE_MS }, async (t) => {
      const auftrag = await gebundeneOffeneKlingelRueckfrage(srv, t, () => uhrVorstellen(srv, ZWISCHEN_AUFTRAG_UND_GESPRAECH_MS));

      assertFristAbgelaufen(await abrufBisZurAntwortfrist(srv, t, { callId: auftrag.callId, antwortfristMs: ANTWORTFRIST_KURZ_MS }));
      assert.equal((await rueckfragenVon(srv, auftrag.callId)).length, 1, "das Warten stellt keine neue Rueckfrage");

      const zweiterAbruf = abruf(srv, { conversationId: auftrag.conversationId, question: ZWEITE_FRAGE });
      await srv.warteBis(t, () => srv.stdout.includes(`${FRAGE_GESTELLT} call=${auftrag.callId}`));
      await uhrVorstellen(srv, ANTWORTFRIST_KURZ_MS);
      const zweiter = await zweiterAbruf;
      assert.equal(zweiter.status, HTTP_OK, zweiter.text);
      const rueckfragen = await rueckfragenVon(srv, auftrag.callId);
      assert.equal(rueckfragen.length, 2, "der zweite Abruf stellt seine Frage als neue Rueckfrage, statt wieder zu warten");
      assert.deepEqual(rueckfragen[1].questions, [ZWEITE_FRAGE]);
      assert.equal(rueckfragen[0].status, "open", "die Klingel-Rueckfrage bleibt offen");

      await beantworte(srv, auftrag);
      const dritter = await abruf(srv, { conversationId: auftrag.conversationId });
      assert.equal(dritter.body?.status, "answered", `die spaete Antwort der Klingel-Rueckfrage liefert der naechste Abruf (${dritter.text})`);
      assert.ok(dritter.body.answer.includes(MELDUNG_A) && dritter.body.answer.includes(MELDUNG_B), dritter.text);
      assert.equal((await rueckfragenVon(srv, auftrag.callId)).length, 2);
    });
  });
});

const gerisseneDecke = () => ({
  [BOOTSTRAP_TENANT_ID]: { inputTokens: 0, outputTokens: 0, costEur: GERISSENE_DECKE_EUR, calls: 1 },
});

test("offene Klingel-Rueckfrage bei gerissener Kostendecke und bei eingehendem Anruf", async (ctx) => {
  const anrufe = [
    offeneKlingelAm({ id: ANRUF_DECKE_OFFENE_KLINGEL, to: "+4915122349994" }),
    offeneKlingelAm({ id: ANRUF_EINGEHEND_OFFENE_KLINGEL, to: "+4915122349996", direction: "inbound" }),
  ];
  await mitServer(rueckfrageEnv({ antwortfristMs: ANTWORTFRIST_LANG_MS, imGespraech: false }), async (srv) => {
    await uhrAnhalten(srv);
    await ctx.test("Kostendecke: auch bei gerissener Decke wartet der Abruf auf die offene Klingel-Rueckfrage und wird nie mit 402 abgelehnt", { timeout: ZEITGRENZE_MS }, async (t) => {
      assert.equal((await rueckfragenVon(srv, ANRUF_DECKE_OFFENE_KLINGEL))[0]?.status, "open", "Vorbedingung: die Klingel-Rueckfrage ist offen");
      const ergebnis = await abrufBisZurAntwortfrist(srv, t, { callId: ANRUF_DECKE_OFFENE_KLINGEL, antwortfristMs: ANTWORTFRIST_LANG_MS });
      assert.notEqual(ergebnis.status, HTTP_PAYMENT_REQUIRED, `ein ElevenLabs-Werkzeug antwortet nie 402 wegen der Kostendecke, die Minuten-Wache beendet den Anruf (${ergebnis.text})`);
      assertFristAbgelaufen(ergebnis);
      const rueckfragen = await rueckfragenVon(srv, ANRUF_DECKE_OFFENE_KLINGEL);
      assert.equal(rueckfragen.length, 1, "das Warten stellt keine neue Rueckfrage");
      assert.ok(rueckfragen[0].openingAwaitedAt, "der Abruf hat auf die Klingel-Rueckfrage gewartet");
    });

    await ctx.test("eingehender Anruf: auf eine offene Klingel-Rueckfrage wird nur bei ausgehenden Anrufen gewartet", async () => {
      assert.equal((await rueckfragenVon(srv, ANRUF_EINGEHEND_OFFENE_KLINGEL))[0]?.status, "open", "Vorbedingung: die Klingel-Rueckfrage ist offen");
      assertWieHeuteAbgelehnt(await abruf(srv, { conversationId: gespraechVon(ANRUF_EINGEHEND_OFFENE_KLINGEL) }));
      const rueckfragen = await rueckfragenVon(srv, ANRUF_EINGEHEND_OFFENE_KLINGEL);
      assert.ok(!rueckfragen[0].openingAwaitedAt, "beim eingehenden Anruf wird nicht gewartet");
    });
  }, { anrufe, usage: gerisseneDecke() });
});

test("offene Klingel-Rueckfrage bei einem Mandanten, dessen Profil Rueckfragen verbietet", async (ctx) => {
  const anrufe = [
    offeneKlingelAm({ id: ANRUF_OHNE_RUECKFRAGERECHT, to: "+4915122349981", tenantId: MANDANT_OHNE_RUECKFRAGERECHT }),
    offeneKlingelAm({ id: ANRUF_MIT_RUECKFRAGERECHT, to: "+4915122349982", tenantId: MANDANT_MIT_RUECKFRAGERECHT }),
  ];
  const mandanten = [
    { id: MANDANT_OHNE_RUECKFRAGERECHT, status: "active", ownerName: "Ohne Rueckfragen" },
    { id: MANDANT_MIT_RUECKFRAGERECHT, status: "active", ownerName: "Mit Rueckfragen" },
  ];
  const profiles = {
    [MANDANT_OHNE_RUECKFRAGERECHT]: { allowConsult: false },
    [MANDANT_MIT_RUECKFRAGERECHT]: { allowConsult: true },
  };
  await mitServer(rueckfrageEnv({ antwortfristMs: ANTWORTFRIST_KURZ_MS, imGespraech: false }), async (srv) => {
    await uhrAnhalten(srv);
    await ctx.test("Gegenprobe: derselbe Aufbau mit Rueckfragerecht im Profil wartet auf die offene Klingel-Rueckfrage", { timeout: ZEITGRENZE_MS }, async (t) => {
      assert.equal((await rueckfragenVon(srv, ANRUF_MIT_RUECKFRAGERECHT))[0]?.status, "open", "Vorbedingung: die Klingel-Rueckfrage ist offen");
      assertFristAbgelaufen(await abrufBisZurAntwortfrist(srv, t, { callId: ANRUF_MIT_RUECKFRAGERECHT, antwortfristMs: ANTWORTFRIST_KURZ_MS }));
      const rueckfragen = await rueckfragenVon(srv, ANRUF_MIT_RUECKFRAGERECHT);
      assert.ok(rueckfragen[0].openingAwaitedAt, "mit Rueckfragerecht hat der Abruf auf die Klingel-Rueckfrage gewartet");
    });

    await ctx.test("ohne Rueckfragerecht im Profil wartet der Abruf nicht auf die offene Klingel-Rueckfrage, sondern wird sofort abgelehnt", { timeout: ZEITGRENZE_MS }, async () => {
      assert.equal((await rueckfragenVon(srv, ANRUF_OHNE_RUECKFRAGERECHT))[0]?.status, "open", "Vorbedingung: die Klingel-Rueckfrage ist offen");
      assertWieHeuteAbgelehnt(await abruf(srv, { conversationId: gespraechVon(ANRUF_OHNE_RUECKFRAGERECHT) }));
      const rueckfragen = await rueckfragenVon(srv, ANRUF_OHNE_RUECKFRAGERECHT);
      assert.equal(rueckfragen.length, 1, "ohne Rueckfragerecht entsteht keine neue Rueckfrage");
      assert.ok(!rueckfragen[0].openingAwaitedAt, "ohne Rueckfragerecht wird das einmalige Warten nicht verbraucht");
    });
  }, { anrufe, mandanten, profiles });
});
