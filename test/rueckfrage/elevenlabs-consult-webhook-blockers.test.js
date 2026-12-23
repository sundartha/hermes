import test, { before } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { KEY_FACTS_LIMITS } from "../../src/begriffe/anrufe.ts";
import { CONSULT_POLL_HOLD_MS, MAX_OPEN_POLLS_PER_CALL } from "../../src/consult/delivery.ts";
import { ANTWORTFRIST_MS, abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { neuePglite } from "../pglite-helfer.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const HTTP_NOT_FOUND = 404;

const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "el-tool-token-testgeheim";

const OUTBOUND_CALL_ID = "call_el_outbound";
const OUTBOUND_CONVERSATION_ID = "conv_el_outbound_1";
const INBOUND_CALL_ID = "call_el_inbound";
const INBOUND_CONVERSATION_ID = "conv_el_inbound_1";

const QUESTION = "Darf ich den Termin am Donnerstag zusagen?";

const CONSULT_ON_ENV = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
});

const SHORT_CONSULT_ENV = Object.freeze({
  CONSULT_WAIT_MS: "200",
  CONSULT_OPEN_MS: "1500",
  EL_CONSULT_DELIVERY_MS: "400",
  EL_CONSULT_ACK_MS: "400",
  EL_CONSULT_ANSWER_MS: "1500",
});

const WEBHOOK_ENV = Object.freeze({
  ...CONSULT_ON_ENV,
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  ...SHORT_CONSULT_ENV,
});

const ANTWORT_OFFEN_MS = 20_000;
const BEANTWORTBAR_ENV = Object.freeze({
  ...WEBHOOK_ENV,
  CONSULT_OPEN_MS: String(ANTWORT_OFFEN_MS),
  EL_CONSULT_DELIVERY_MS: String(ANTWORT_OFFEN_MS),
  EL_CONSULT_ACK_MS: "0",
  EL_CONSULT_ANSWER_MS: String(ANTWORT_OFFEN_MS),
});

const PLATZ_BELEGT_MS = ANTWORTFRIST_MS;
const PLATZ_BELEGT_ENV = Object.freeze({
  ...WEBHOOK_ENV,
  CONSULT_OPEN_MS: String(PLATZ_BELEGT_MS),
  EL_CONSULT_DELIVERY_MS: String(PLATZ_BELEGT_MS),
  EL_CONSULT_ANSWER_MS: String(PLATZ_BELEGT_MS),
});

const MAX_DURATION_S = 300;
const ANSWERED_AGO_MS = 5000;
const PARALLELE_AUFRUFE = 8;

const post = (srv, body, { headers = {}, wartezeitMs = 0 } = {}) =>
  abrufMitFrist(
    `${srv.localUrl}${CONSULT_PATH}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    },
    { wartezeitMs },
  );

const withToken = (srv, conversationId, { wartezeitMs } = {}) =>
  post(
    srv,
    { conversation_id: conversationId, question: QUESTION },
    { headers: { [TOOL_TOKEN_HEADER]: TOOL_TOKEN }, wartezeitMs },
  );

const callOf = async (srv, id) => (await srv.leseSpeicher()).calls.find((call) => call.id === id);
const consultCount = (call) => (Array.isArray(call.consults) ? call.consults.length : 0);

const laufenderAnruf = (overrides) =>
  seedCall({
    status: "active",
    maxDurationS: MAX_DURATION_S,
    answeredAt: new Date(Date.now() - ANSWERED_AGO_MS).toISOString(),
    ...overrides,
  });

const outboundSeed = (overrides = {}) =>
  seedState({
    calls: [
      laufenderAnruf({
        id: OUTBOUND_CALL_ID,
        direction: "outbound",
        elevenlabsConversationId: OUTBOUND_CONVERSATION_ID,
        ...overrides,
      }),
    ],
  });

let makePgStore;
before(async () => {
  ({ makePgStore } = await import("../../src/store/pg.js"));
});

async function makePgTestStore() {
  const db = await neuePglite();
  const runner = {
    withClient: (fn) => fn({ query: (sql, params) => db.query(sql, params), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return { store, runner };
}

const newCall = (over = {}) => ({
  direction: "outbound",
  from: "+49",
  to: "+49",
  tenantId: BOOTSTRAP_TENANT_ID,
  ...over,
});

test("EL-CONSULT BL-1b: die ElevenLabs-Kennung ueberlebt Schreiben und Wiederlesen im pg-Store (Spalte + Flush + rowToCall)", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  assert.equal(created.elevenlabsConversationId, null, "pg-Call-Default: null, nie undefined");

  await store.recordElevenlabsConversationId(created.id, "conv_el_pg");
  await store.save();

  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal(
    (await reopened.leseCall(created.id)).elevenlabsConversationId,
    "conv_el_pg",
    "Kennung ueberlebt den Reopen - ohne Spalte + ON CONFLICT DO UPDATE SET + rowToCall ginge sie beim Restart verloren UND der naechste Flush schriebe NULL zurueck",
  );
});

test("EL-CONSULT BL-1c: eine zweite ElevenLabs-Kennung aendert im pg-Store weder den Anruf noch die gespeicherte Zeile", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  await store.recordElevenlabsConversationId(created.id, "conv_el_pg_erste");
  await store.recordElevenlabsConversationId(created.id, "conv_el_pg_zweite");
  assert.equal((await store.leseCall(created.id)).elevenlabsConversationId, "conv_el_pg_erste");
  await store.save();

  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal((await reopened.leseCall(created.id)).elevenlabsConversationId, "conv_el_pg_erste");
});

async function rueckfrageMitAntwort(srv, { frage: gestellteFrage, antworten, nach }) {
  const webhook = abrufMitFrist(
    `${srv.localUrl}${CONSULT_PATH}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", [TOOL_TOKEN_HEADER]: TOOL_TOKEN },
      body: JSON.stringify({ conversation_id: OUTBOUND_CONVERSATION_ID, question: gestellteFrage }),
    },
    { wartezeitMs: ANTWORT_OFFEN_MS },
  ).then(async (res) => ({ status: res.status, body: await res.json() }));
  const abfrage = abrufMitFrist(
    `${srv.localUrl}/api/calls/${OUTBOUND_CALL_ID}/consult${nach ? `?after=${nach}` : ""}`,
    {},
    { wartezeitMs: CONSULT_POLL_HOLD_MS },
  ).then((res) => res.json());
  abfrage.catch(() => {});
  const ereignis = await Promise.race([
    abfrage,
    webhook.then((ohneAntwort) =>
      assert.fail(
        `Rueckfrage "${gestellteFrage}" endete, bevor der Auftraggeber antworten konnte: ${JSON.stringify(ohneAntwort)}`,
      ),
    ),
  ]);
  const annahme = await abrufMitFrist(`${srv.localUrl}/api/calls/${OUTBOUND_CALL_ID}/consult/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event_id: ereignis.eventId, answers: antworten }),
  });
  return {
    ereignis,
    annahme: { status: annahme.status, body: await annahme.json() },
    agent: await webhook,
  };
}

async function pruefeJedeAntwortKommtAn(srv, runden) {
  let nach = null;
  for (const [nummer, { frage: gestellteFrage, antworten }] of runden.entries()) {
    const { ereignis, annahme, agent } = await rueckfrageMitAntwort(srv, {
      frage: gestellteFrage,
      antworten,
      nach,
    });
    assert.deepEqual(
      ereignis,
      { event: "consult", eventId: `c${nummer}`, questions: [gestellteFrage] },
      "der Auftraggeber bekommt jede Rueckfrage als eigenes Ereignis",
    );
    assert.deepEqual(
      annahme,
      { status: SCHUTZ_HTTP_OK, body: { accepted: true, merged_facts: antworten.length } },
      "dem Auftraggeber wird die ganze Antwort als uebernommen gemeldet",
    );
    assert.deepEqual(
      agent,
      { status: SCHUTZ_HTTP_OK, body: { status: "answered", reason: null, answer: antworten.join(" ") } },
      `der Agent bekommt auf "${gestellteFrage}" genau die Antwort auf diese Frage`,
    );
    nach = ereignis.eventId;
  }
}

test("EL-CONSULT BL-2: der Agent darf in einem Anruf mehrmals nacheinander rueckfragen und bekommt zu jeder Frage deren eigene Antwort", async () => {
  const srv = await starteHermesAufPglite({ env: BEANTWORTBAR_ENV, seed: outboundSeed() });
  try {
    await pruefeJedeAntwortKommtAn(srv, [
      { frage: QUESTION, antworten: ["Donnerstag passt."] },
      { frage: "Darf es auch etwas teurer werden?", antworten: ["Ja, etwas teurer ist in Ordnung."] },
      { frage: "Soll ich deine Adresse nennen?", antworten: ["Nein, die Adresse bleibt privat."] },
    ]);
  } finally {
    await srv.stop();
  }
});

test("EL-CONSULT BL-2b: auch bei einem Briefing mit der hoechsten erlaubten Faktenzahl erreicht jede Antwort den Agenten vollstaendig", async () => {
  const volleFakten = Array.from({ length: KEY_FACTS_LIMITS.maxItems }, (_, i) => `Briefing-Fakt ${i}`);
  const srv = await starteHermesAufPglite({
    env: BEANTWORTBAR_ENV,
    seed: outboundSeed({ context: { key_facts: volleFakten } }),
  });
  try {
    await pruefeJedeAntwortKommtAn(srv, [
      { frage: QUESTION, antworten: ["Donnerstag passt.", "Aber erst am Nachmittag."] },
      { frage: "Soll ich deine Adresse nennen?", antworten: ["Nein, die Adresse bleibt privat."] },
    ]);
  } finally {
    await srv.stop();
  }
});

test("EL-CONSULT BL-3: ein INBOUND-Anruf wird abgelehnt, auch bei gueltigem Token und laufendem Gespraech", async (ctx) => {
  const srv = await starteHermesAufPglite({
    env: WEBHOOK_ENV,
    seed: seedState({
      calls: [
        laufenderAnruf({
          id: INBOUND_CALL_ID,
          direction: "inbound",
          elevenlabsConversationId: INBOUND_CONVERSATION_ID,
        }),
        laufenderAnruf({
          id: OUTBOUND_CALL_ID,
          direction: "outbound",
          elevenlabsConversationId: OUTBOUND_CONVERSATION_ID,
        }),
      ],
    }),
  });
  try {
    await ctx.test("Inbound -> abgelehnt, fremde Rede erreicht den Tenant-Kontext nicht", async () => {
      const res = await withToken(srv, INBOUND_CONVERSATION_ID);
      assert.equal(
        res.status,
        HTTP_NOT_FOUND,
        "call.direction === 'outbound' ist der Sicherheitskern (consult/in-call.js)",
      );
      assert.equal(consultCount(await callOf(srv, INBOUND_CALL_ID)), 0, "kein Consult am Inbound-Anruf");
    });

    await ctx.test("Gegenprobe: derselbe Server nimmt den gleichwertigen OUTBOUND-Anruf an", async () => {
      const res = await withToken(srv, OUTBOUND_CONVERSATION_ID);
      assert.ok(res.ok, `2xx erwartet, war ${res.status} - dann misst die Ablehnung oben nichts`);
      assert.equal(consultCount(await callOf(srv, OUTBOUND_CALL_ID)), 1);
    });
  } finally {
    await srv.stop();
  }
});

test("EL-CONSULT BL-4: mehr gleichzeitige Rueckfragen am selben Anruf als erlaubt -> die ueberzaehligen werden abgelehnt statt gehalten", async (ctx) => {
  const srv = await starteHermesAufPglite({ env: PLATZ_BELEGT_ENV, seed: outboundSeed() });
  try {
    const antworten = await Promise.all(
      Array.from({ length: PARALLELE_AUFRUFE }, () =>
        withToken(srv, OUTBOUND_CONVERSATION_ID, { wartezeitMs: PLATZ_BELEGT_MS }),
      ),
    );
    const angenommen = antworten.filter((res) => res.ok).length;

    await ctx.test("hoechstens MAX_OPEN_POLLS_PER_CALL Aufrufe werden gehalten", () => {
      assert.ok(
        angenommen <= MAX_OPEN_POLLS_PER_CALL,
        `hoechstens ${MAX_OPEN_POLLS_PER_CALL} angenommen erwartet, waren ${angenommen} von ${PARALLELE_AUFRUFE}`,
      );
    });

    await ctx.test("Positiv-Kontrolle: mindestens ein Aufruf wird angenommen", () => {
      assert.ok(angenommen >= 1, "ein Endpunkt, der alles ablehnt, misst die Obergrenze nicht");
    });

    await ctx.test("kein Consult ueber der Obergrenze angelegt", async () => {
      const angelegt = consultCount(await callOf(srv, OUTBOUND_CALL_ID));
      assert.ok(
        angelegt <= MAX_OPEN_POLLS_PER_CALL,
        `hoechstens ${MAX_OPEN_POLLS_PER_CALL} Consults erwartet, waren ${angelegt}`,
      );
    });
  } finally {
    await srv.stop();
  }
});

const { elInboundInitSpawnEnv, initBindungsKoerper, spawnSeedWartenderElCall } = await import(
  "../_iel-inbound-harness.js"
);
const { OWNER_TEST_NUMBER } = await import("../helpers.js");

const SCHUTZ_HTTP_OK = 200;
const SCHUTZ_HTTP_BAD_REQUEST = 400;
const SCHUTZ_HTTP_FORBIDDEN = 403;
const SCHUTZ_HTTP_SERVER_ERROR = 500;

const LOOKUP_PATH = "/webhooks/elevenlabs/lookup";
const SCHUTZ_CALL_ID = "call_el_schutz";
const SCHUTZ_CONVERSATION_ID = "conv_el_schutz_1";
const DEFEKT_CALL_ID = "call_el_schutz_defekt";
const DEFEKT_CONVERSATION_ID = "conv_el_schutz_defekt_1";
const UNBEKANNTE_CONVERSATION_ID = "conv_el_schutz_unbekannt";
const FALSCHES_TOOL_TOKEN = "el-tool-token-falsch";
const LOOKUP_QUERY = "opening hours Grove Street Auto Repair Portland";

const SCHUTZ_WEBHOOK_ENV = Object.freeze({
  ...CONSULT_ON_ENV,
  EXA_API_KEY: "exa-test-key",
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  MULTI_TENANT: "true",
});

const schutzSeed = () =>
  seedState({
    calls: [
      laufenderAnruf({
        id: SCHUTZ_CALL_ID,
        direction: "outbound",
        elevenlabsConversationId: SCHUTZ_CONVERSATION_ID,
      }),
      laufenderAnruf({
        id: DEFEKT_CALL_ID,
        direction: "outbound",
        elevenlabsConversationId: DEFEKT_CONVERSATION_ID,
        consults: {},
        lookupLog: {},
      }),
    ],
  });

const webhookAntwort = async (srv, { pfad, token = TOOL_TOKEN, body }) => {
  const res = await abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [TOOL_TOKEN_HEADER]: token },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

const frage = (conversationId, question, token = TOOL_TOKEN) => ({
  pfad: CONSULT_PATH,
  token,
  body: { conversation_id: conversationId, question },
});

const recherche = (conversationId, query, token = TOOL_TOKEN) => ({
  pfad: LOOKUP_PATH,
  token,
  body: { conversation_id: conversationId, query },
});

test("[NIE1] Konsultations- und Recherche-Webhook antworten mit 403, 404, 400 und 500 samt bisherigem Text, nie mit 200", async () => {
  const srv = await starteHermesAufPglite({ env: SCHUTZ_WEBHOOK_ENV, seed: schutzSeed() });
  try {
    const verweigert = { status: SCHUTZ_HTTP_FORBIDDEN, body: { error: "token" } };
    const ohneAnruf = { status: HTTP_NOT_FOUND, body: { error: "kein_laufender_anruf" } };
    const intern = { status: SCHUTZ_HTTP_SERVER_ERROR, body: { error: "intern" } };
    const faelle = [
      [frage(SCHUTZ_CONVERSATION_ID, QUESTION, FALSCHES_TOOL_TOKEN), verweigert],
      [recherche(SCHUTZ_CONVERSATION_ID, LOOKUP_QUERY, FALSCHES_TOOL_TOKEN), verweigert],
      [frage(UNBEKANNTE_CONVERSATION_ID, QUESTION), ohneAnruf],
      [recherche(UNBEKANNTE_CONVERSATION_ID, LOOKUP_QUERY), ohneAnruf],
      [
        frage(SCHUTZ_CONVERSATION_ID, "   "),
        { status: SCHUTZ_HTTP_BAD_REQUEST, body: { error: "keine_frage" } },
      ],
      [
        recherche(SCHUTZ_CONVERSATION_ID, undefined),
        { status: SCHUTZ_HTTP_BAD_REQUEST, body: { error: "keine_anfrage" } },
      ],
      [frage(DEFEKT_CONVERSATION_ID, QUESTION), intern],
      [recherche(DEFEKT_CONVERSATION_ID, LOOKUP_QUERY), intern],
    ];
    for (const [anfrage, erwartet] of faelle) {
      const antwort = await webhookAntwort(srv, anfrage);
      const fall = `${anfrage.pfad} mit ${JSON.stringify(anfrage.body)}`;
      assert.notEqual(antwort.status, SCHUTZ_HTTP_OK, `${fall} darf nie mit 200 antworten`);
      assert.deepEqual(antwort, erwartet, fall);
    }
    assert.equal(
      consultCount(await callOf(srv, SCHUTZ_CALL_ID)),
      0,
      "keine abgelehnte Rueckfrage legt einen Consult an",
    );
  } finally {
    await srv.stop();
  }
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

const initAntwort = async (srv, { token, bindung }) => {
  const res = await abrufMitFrist(`${srv.localUrl}${INIT_PATH}`, {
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
  const srv = await starteHermesAufPglite({ env, seed: initSeedMitNummer() });
  try {
    const falschesToken = await initAntwort(srv, {
      token: "f".repeat(env.ELEVENLABS_INIT_WEBHOOK_TOKEN.length),
      bindung: INIT_BINDUNGS_TOKEN,
    });
    assert.deepEqual(falschesToken, {
      status: SCHUTZ_HTTP_FORBIDDEN,
      body: { error: "verweigert" },
    });

    const ohneWartendenAnruf = await initAntwort(srv, {
      token: env.ELEVENLABS_INIT_WEBHOOK_TOKEN,
      bindung: UNBEKANNTES_BINDUNGS_TOKEN,
    });
    assert.deepEqual(ohneWartendenAnruf, {
      status: HTTP_NOT_FOUND,
      body: { error: "kein_laufender_anruf" },
    });

    await srv.sql(LESEN_DER_ANRUFE_VERWEIGERT_SQL);
    const innererFehler = await initAntwort(srv, {
      token: env.ELEVENLABS_INIT_WEBHOOK_TOKEN,
      bindung: INIT_BINDUNGS_TOKEN,
    });
    assert.deepEqual(innererFehler, {
      status: SCHUTZ_HTTP_SERVER_ERROR,
      body: { error: "intern" },
    });
  } finally {
    await srv.stop();
  }
});

test("[NIE3] Sprachroute antwortet mit 404 fuer fehlendes Audio und 403 ohne Signatur", async () => {
  const srv = await starteHermesAufPglite({
    env: { SKIP_TWILIO_SIGNATURE_CHECK: "false", MULTI_TENANT: "true" },
  });
  try {
    const audio = await abrufMitFrist(`${srv.localUrl}/voice/tts/unbekanntes-audio-token`);
    assert.equal(audio.status, HTTP_NOT_FOUND, "fehlendes Audio ist 404");
    assert.equal(await audio.text(), "", "fehlendes Audio hat keinen Koerper");

    const ohneSignatur = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, { method: "POST" });
    assert.equal(ohneSignatur.status, SCHUTZ_HTTP_FORBIDDEN, "ungueltige Inbound-Signatur ist 403");
    assert.equal(await ohneSignatur.text(), "invalid inbound signature");

    assert.equal((await srv.leseSpeicher()).calls.length, 0, "keine Ablehnung waehlt einen Anruf");
  } finally {
    await srv.stop();
  }
});
