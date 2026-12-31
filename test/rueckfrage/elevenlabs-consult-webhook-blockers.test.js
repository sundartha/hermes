import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { OWNER_TEST_NUMBER, seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { KEY_FACTS_LIMITS } from "../../src/begriffe/anrufe.ts";
import { makePgStore } from "../../src/store/pg.js";
import { elInboundInitSpawnEnv, initBindungsKoerper, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { neueTestdatenbank } from "../testdatenbank.js";
import { uhrAnhalten } from "../helpers/test-uhr.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const GRENZE = Object.freeze({ timeout: 120_000 });

const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const LOOKUP_PATH = "/webhooks/elevenlabs/lookup";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "el-tool-token-testgeheim";
const FALSCHES_TOOL_TOKEN = "el-tool-token-falsch";

const QUESTION = "Darf ich den Termin am Donnerstag zusagen?";
const LOOKUP_QUERY = "opening hours Grove Street Auto Repair Portland";

const ANTWORT_OFFEN_MS = 20_000;
const WEBHOOK_ENV = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  EXA_API_KEY: "exa-test-key",
  CONSULT_WAIT_MS: "200",
  CONSULT_OPEN_MS: String(ANTWORT_OFFEN_MS),
  EL_CONSULT_DELIVERY_MS: String(ANTWORT_OFFEN_MS),
  EL_CONSULT_ACK_MS: "0",
  EL_CONSULT_ANSWER_MS: String(ANTWORT_OFFEN_MS),
});

const MAX_DURATION_S = 300;
const ANSWERED_AGO_MS = 5000;

const ANRUF_NACHEINANDER = "call_nacheinander";
const ANRUF_VOLLES_BRIEFING = "call_volles_briefing";
const ANRUF_EINGEHEND = "call_eingehend";
const ANRUF_GLEICHZEITIG = "call_gleichzeitig";
const ANRUF_AFTER_LISTE = "call_after_liste";
const ANRUF_ABGELEHNT = "call_abgelehnt";
const ANRUF_DEFEKT = "call_defekt";
const gespraechVon = (callId) => `conv_${callId}`;

const laufenderAnruf = (id, overrides = {}) =>
  seedCall({
    id,
    status: "active",
    direction: "outbound",
    maxDurationS: MAX_DURATION_S,
    answeredAt: new Date(Date.now() - ANSWERED_AGO_MS).toISOString(),
    elevenlabsConversationId: gespraechVon(id),
    ...overrides,
  });

let srv;
before(async () => {
  srv = await starteHermesAufTestdatenbank({
    env: WEBHOOK_ENV,
    seed: seedState({
      calls: [
        laufenderAnruf(ANRUF_NACHEINANDER),
        laufenderAnruf(ANRUF_VOLLES_BRIEFING, {
          context: { key_facts: Array.from({ length: KEY_FACTS_LIMITS.maxItems }, (_, i) => `Briefing-Fakt ${i}`) },
        }),
        laufenderAnruf(ANRUF_EINGEHEND, { direction: "inbound" }),
        laufenderAnruf(ANRUF_GLEICHZEITIG),
        laufenderAnruf(ANRUF_AFTER_LISTE),
        laufenderAnruf(ANRUF_ABGELEHNT),
        laufenderAnruf(ANRUF_DEFEKT, { consults: {}, lookupLog: {} }),
      ],
    }),
  });
  await uhrAnhalten(srv);
});
after(() => srv?.stop());

const alsErgebnis = async (abruf) => {
  const res = await abruf;
  return { status: res.status, body: await res.json() };
};

const webhookAntwort = ({ pfad, token = TOOL_TOKEN, body }) =>
  alsErgebnis(
    abrufMitFrist(`${srv.localUrl}${pfad}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", [TOOL_TOKEN_HEADER]: token },
      body: JSON.stringify(body),
    }),
  );

const frage = (callId, question, token = TOOL_TOKEN) => ({
  pfad: CONSULT_PATH,
  token,
  body: { conversation_id: gespraechVon(callId), question },
});

const recherche = (callId, query, token = TOOL_TOKEN) => ({
  pfad: LOOKUP_PATH,
  token,
  body: { conversation_id: gespraechVon(callId), query },
});

const naechsteRueckfrage = (callId, abfrage = "") => alsErgebnis(abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/consult${abfrage}`));

const beantworte = (callId, eventId, answers) =>
  alsErgebnis(
    abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/consult/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_id: eventId, answers }),
    }),
  );

const gespeicherterAnruf = async (callId) => (await srv.leseSpeicher()).calls.find((call) => call.id === callId);
const rueckfragenVon = async (callId) => (await gespeicherterAnruf(callId)).consults ?? [];

const vorDerAntwortFertig = (agent) =>
  agent.then((ohneAntwort) => assert.fail(`Die Rückfrage endete, bevor jemand antworten konnte: ${JSON.stringify(ohneAntwort)}`));

test("Die ElevenLabs-Kennung eines Anrufs bleibt die zuerst gemeldete, auch nach erneutem Öffnen der Datenbank", async () => {
  const db = await neueTestdatenbank();
  const runner = {
    withClient: (fn) => fn({ query: (sql, params) => db.query(sql, params), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  const { id } = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.recordElevenlabsConversationId(id, "conv_el_pg_erste");
  await store.recordElevenlabsConversationId(id, "conv_el_pg_zweite");
  assert.equal((await store.leseCall(id)).elevenlabsConversationId, "conv_el_pg_erste");

  const wiederGeoeffnet = makePgStore(runner);
  await wiederGeoeffnet.init();
  assert.equal((await wiederGeoeffnet.leseCall(id)).elevenlabsConversationId, "conv_el_pg_erste");
});

async function pruefeJedeAntwortKommtAn(callId, runden) {
  let abfrage = "";
  for (const [nummer, { gefragt, antworten }] of runden.entries()) {
    const agent = webhookAntwort(frage(callId, gefragt));
    const ereignis = await Promise.race([naechsteRueckfrage(callId, abfrage), vorDerAntwortFertig(agent)]);
    assert.deepEqual(
      ereignis,
      { status: HTTP_OK, body: { event: "consult", eventId: `c${nummer}`, questions: [gefragt] } },
      "der Auftraggeber bekommt jede Rückfrage als eigenes Ereignis",
    );
    assert.deepEqual(
      await beantworte(callId, ereignis.body.eventId, antworten),
      { status: HTTP_OK, body: { accepted: true, merged_facts: antworten.length } },
      "dem Auftraggeber wird die ganze Antwort als übernommen gemeldet",
    );
    assert.deepEqual(
      await agent,
      { status: HTTP_OK, body: { status: "answered", reason: null, answer: antworten.join(" ") } },
      `der Agent bekommt auf "${gefragt}" genau die Antwort auf diese Frage`,
    );
    abfrage = `?after=${ereignis.body.eventId}`;
  }
}

test("EL-CONSULT BL-2: der Agent darf in einem Anruf mehrmals nacheinander rueckfragen und bekommt zu jeder Frage deren eigene Antwort", GRENZE, () =>
  pruefeJedeAntwortKommtAn(ANRUF_NACHEINANDER, [
    { gefragt: QUESTION, antworten: ["Donnerstag passt."] },
    { gefragt: "Darf es auch etwas teurer werden?", antworten: ["Ja, etwas teurer ist in Ordnung."] },
    { gefragt: "Soll ich deine Adresse nennen?", antworten: ["Nein, die Adresse bleibt privat."] },
  ]));

test("EL-CONSULT BL-2b: auch bei einem Briefing mit der hoechsten erlaubten Faktenzahl erreicht jede Antwort den Agenten vollstaendig", GRENZE, () =>
  pruefeJedeAntwortKommtAn(ANRUF_VOLLES_BRIEFING, [
    { gefragt: QUESTION, antworten: ["Donnerstag passt.", "Aber erst am Nachmittag."] },
    { gefragt: "Soll ich deine Adresse nennen?", antworten: ["Nein, die Adresse bleibt privat."] },
  ]));

test("EL-CONSULT BL-3: ein eingehender Anruf darf keine Rückfrage stellen, auch bei gültigem Token und laufendem Gespräch", GRENZE, async (t) => {
  const gestellt = srv.warteBis(t, async () => (await rueckfragenVon(ANRUF_EINGEHEND)).length > 0);
  const antwort = await Promise.race([webhookAntwort(frage(ANRUF_EINGEHEND, QUESTION)), gestellt.then(() => "Rückfrage gestellt")]);
  assert.deepEqual(antwort, { status: HTTP_NOT_FOUND, body: { error: "kein_laufender_anruf" } });
  assert.deepEqual(await rueckfragenVon(ANRUF_EINGEHEND), []);
});

test("EL-CONSULT BL-4: stellt der Agent in einem Anruf drei Rückfragen gleichzeitig, werden alle drei gestellt und jede bekommt ihre eigene Antwort", GRENZE, async (t) => {
  const antwortAuf = {
    "Passt Donnerstag um zehn?": "Donnerstag passt.",
    "Darf es auch etwas teurer werden?": "Etwas teurer ist in Ordnung.",
    "Soll ich deine Adresse nennen?": "Die Adresse bleibt privat.",
  };
  const agent = Object.keys(antwortAuf).map((question) => webhookAntwort(frage(ANRUF_GLEICHZEITIG, question)));
  const alleGestellt = srv.warteBis(t, async () => (await rueckfragenVon(ANRUF_GLEICHZEITIG)).length === 3);
  await Promise.race([alleGestellt, ...agent.map(vorDerAntwortFertig)]);
  for (const { id, questions } of await rueckfragenVon(ANRUF_GLEICHZEITIG)) await beantworte(ANRUF_GLEICHZEITIG, id, [antwortAuf[questions[0]]]);
  assert.deepEqual(await Promise.all(agent), [
    { status: HTTP_OK, body: { status: "answered", reason: null, answer: "Donnerstag passt." } },
    { status: HTTP_OK, body: { status: "answered", reason: null, answer: "Etwas teurer ist in Ordnung." } },
    { status: HTTP_OK, body: { status: "answered", reason: null, answer: "Die Adresse bleibt privat." } },
  ]);
});

test("Gibt der Auftraggeber after doppelt an, bekommt er die offene Rückfrage wie ohne after", GRENZE, async () => {
  const agent = webhookAntwort(frage(ANRUF_AFTER_LISTE, QUESTION));
  const offeneFrage = { status: HTTP_OK, body: { event: "consult", eventId: "c0", questions: [QUESTION] } };
  assert.deepEqual(await Promise.race([naechsteRueckfrage(ANRUF_AFTER_LISTE), vorDerAntwortFertig(agent)]), offeneFrage);
  assert.deepEqual(await Promise.race([naechsteRueckfrage(ANRUF_AFTER_LISTE, "?after=c0&after=c1"), vorDerAntwortFertig(agent)]), offeneFrage);
  await beantworte(ANRUF_AFTER_LISTE, "c0", ["Donnerstag passt."]);
  await agent;
});

test("[NIE1] Konsultations- und Recherche-Webhook antworten mit 403, 404, 400 und 500 samt bisherigem Text, nie mit 200", GRENZE, async () => {
  const verweigert = { status: HTTP_FORBIDDEN, body: { error: "token" } };
  const ohneAnruf = { status: HTTP_NOT_FOUND, body: { error: "kein_laufender_anruf" } };
  const intern = { status: HTTP_SERVER_ERROR, body: { error: "intern" } };
  const faelle = [
    [frage(ANRUF_ABGELEHNT, QUESTION, FALSCHES_TOOL_TOKEN), verweigert],
    [recherche(ANRUF_ABGELEHNT, LOOKUP_QUERY, FALSCHES_TOOL_TOKEN), verweigert],
    [frage("call_gibt_es_nicht", QUESTION), ohneAnruf],
    [recherche("call_gibt_es_nicht", LOOKUP_QUERY), ohneAnruf],
    [frage(ANRUF_ABGELEHNT, "   "), { status: HTTP_BAD_REQUEST, body: { error: "keine_frage" } }],
    [recherche(ANRUF_ABGELEHNT, undefined), { status: HTTP_BAD_REQUEST, body: { error: "keine_anfrage" } }],
    [frage(ANRUF_DEFEKT, QUESTION), intern],
    [recherche(ANRUF_DEFEKT, LOOKUP_QUERY), intern],
  ];
  for (const [anfrage, erwartet] of faelle)
    assert.deepEqual(await webhookAntwort(anfrage), erwartet, `${anfrage.pfad} mit ${JSON.stringify(anfrage.body)}`);
  assert.deepEqual(await rueckfragenVon(ANRUF_ABGELEHNT), [], "keine abgelehnte Rückfrage steht am Anruf");
});

const BINDUNGS_TOKEN_LAENGE = 32;
const INIT_PATH = "/webhooks/elevenlabs/init";
const INIT_TOKEN_HEADER = "x-hermes-init-token";
const INIT_AGENT_ID = "agent_el_schutz";
const INIT_CALL_ID = "call_el_init_schutz";
const INIT_BINDUNGS_TOKEN = "b".repeat(BINDUNGS_TOKEN_LAENGE);
const UNBEKANNTES_BINDUNGS_TOKEN = "c".repeat(BINDUNGS_TOKEN_LAENGE);
const INIT_CONVERSATION_ID = "conv_el_init_schutz";
const FRISCH_BEANTWORTET_S = 2;

const LESEN_DER_ANRUFE_VERWEIGERT_SQL = "REVOKE SELECT ON call FROM hermes_dienst";

const initSeedMitNummer = () => {
  const seed = spawnSeedWartenderElCall({
    callId: INIT_CALL_ID,
    bindungsToken: INIT_BINDUNGS_TOKEN,
    answeredVorS: FRISCH_BEANTWORTET_S,
  });
  seed.numbers = [
    {
      id: "num_owner_seed",
      e164: OWNER_TEST_NUMBER.e164,
      tenantId: BOOTSTRAP_TENANT_ID,
      provider: OWNER_TEST_NUMBER.provider,
      status: "active",
      providerNumberId: null,
    },
  ];
  return seed;
};

const initAntwort = async (hermes, { token, bindung }) => {
  const res = await abrufMitFrist(`${hermes.localUrl}${INIT_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [INIT_TOKEN_HEADER]: token },
    body: JSON.stringify(
      initBindungsKoerper({
        bindung,
        agentId: INIT_AGENT_ID,
        conversationId: INIT_CONVERSATION_ID,
      }),
    ),
  });
  return { status: res.status, body: await res.json() };
};

test("[NIE2] Init-Webhook antwortet mit 403 verweigert, 404 kein_laufender_anruf und 500 intern", async () => {
  const env = elInboundInitSpawnEnv(INIT_AGENT_ID);
  const hermes = await starteHermesAufTestdatenbank({ env, seed: initSeedMitNummer() });
  try {
    const falschesToken = await initAntwort(hermes, {
      token: "f".repeat(env.ELEVENLABS_INIT_WEBHOOK_TOKEN.length),
      bindung: INIT_BINDUNGS_TOKEN,
    });
    assert.deepEqual(falschesToken, {
      status: HTTP_FORBIDDEN,
      body: { error: "verweigert" },
    });

    const ohneWartendenAnruf = await initAntwort(hermes, {
      token: env.ELEVENLABS_INIT_WEBHOOK_TOKEN,
      bindung: UNBEKANNTES_BINDUNGS_TOKEN,
    });
    assert.deepEqual(ohneWartendenAnruf, {
      status: HTTP_NOT_FOUND,
      body: { error: "kein_laufender_anruf" },
    });

    await hermes.sql(LESEN_DER_ANRUFE_VERWEIGERT_SQL);
    const innererFehler = await initAntwort(hermes, {
      token: env.ELEVENLABS_INIT_WEBHOOK_TOKEN,
      bindung: INIT_BINDUNGS_TOKEN,
    });
    assert.deepEqual(innererFehler, {
      status: HTTP_SERVER_ERROR,
      body: { error: "intern" },
    });
  } finally {
    await hermes.stop();
  }
});
