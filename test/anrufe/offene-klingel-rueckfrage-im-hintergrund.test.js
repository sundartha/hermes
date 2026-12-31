import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, begruessungszeile, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv, isoVor, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const AGENT_ID = "agent_7658_h3";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const ABSENDER = "+15005550006";
const ANGERUFENER = "+491737250000";
const OBJECTIVE = "Nachrichten des Tages vorlesen";
const BEGRUESSUNGSZEILE = begruessungszeile(`Es geht um Folgendes: ${OBJECTIVE}.`);
const KLINGEL_FRAGE = "Welche konkreten Nachrichten soll ich vorlesen?";
const ZWEITE_KLINGEL_FRAGE = "Wie viele Meldungen sollen es sein?";
const ZUSAMMENFASSUNG = "Der Auftraggeber moechte die Nachrichten des Tages hoeren.";
const GET_CONSULT = "get_consult";
const NUR_LEERZEICHEN = "   ";
const TOKEN_BREITE = 32;
const ABGEHOBEN_VOR_S = 2;
const DYNAMIC_VARIABLES_KEYS = "background begruessung_hinweis call_limit_s callee callee_relation callee_timezone constraints consult_available eroeffnung eroeffnung_gesagt inbound_situation lookup_available mandate may_agree objective open_points opening_line owner_name owner_timezone situation task tenant_token today voicemail_line".split(" ");
const RUECKFRAGE_ENV = { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true", IN_CALL_CONSULT_ENABLED: "true" };
const RUECKFRAGE_GESPERRT_ENV = { CONSULT_ENABLED: "false", ASSISTANT_CONTEXT_ENABLED: "true", IN_CALL_CONSULT_ENABLED: "true" };

const VOR_DEM_INIT = "2026-01-01T09:58:00.000Z";
const BEANTWORTET_VOR_DEM_INIT = "2026-01-01T09:59:00.000Z";

const bindungsToken = (nummer) => String(nummer).padStart(TOKEN_BREITE, "0");

const offeneRueckfrage = ({ seq = 0, questions = [KLINGEL_FRAGE], askedAt = VOR_DEM_INIT } = {}) => ({
  id: `c${String(seq)}`,
  seq,
  questions,
  status: "open",
  askedAt,
  answeredAt: null,
  answeredFacts: 0,
});

const beantworteteKlingelRueckfrage = () => ({
  ...offeneRueckfrage(),
  status: "answered",
  answeredAt: BEANTWORTET_VOR_DEM_INIT,
  answeredFacts: 1,
  answeredFactsFrom: 0,
});

const ausgehenderAnruf = (nummer, extra = {}) =>
  seedCall({
    id: `call_7658_h3_${String(nummer)}`,
    direction: "outbound",
    from: ABSENDER,
    to: ANGERUFENER,
    goal: OBJECTIVE,
    answeredAt: isoVor(ABGEHOBEN_VOR_S),
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    streamToken: bindungsToken(nummer),
    context: { summary: ZUSAMMENFASSUNG },
    ...BEGRUESSUNGSZEILE,
    ...extra,
  });

const MIT_FRAGEN = [
  { lage: "eine offene Rueckfrage ohne sonstigen Hintergrund", anruf: ausgehenderAnruf(1, { context: {}, consults: [offeneRueckfrage()] }), fragen: [KLINGEL_FRAGE] },
  {
    lage: "zwei offene Rueckfragen",
    anruf: ausgehenderAnruf(2, { consults: [offeneRueckfrage(), offeneRueckfrage({ seq: 1, questions: [ZWEITE_KLINGEL_FRAGE] })] }),
    fragen: [KLINGEL_FRAGE, ZWEITE_KLINGEL_FRAGE],
  },
];

const OHNE_WIRKUNG = [
  { lage: "ohne lesbaren Zeitpunkt", anruf: ausgehenderAnruf(3, { consults: [offeneRueckfrage({ askedAt: null })] }) },
  { lage: "schon beantwortet", anruf: ausgehenderAnruf(4, { consults: [beantworteteKlingelRueckfrage()] }) },
  { lage: "abgelaufen", anruf: ausgehenderAnruf(5, { consults: [{ ...offeneRueckfrage(), status: "expired" }] }) },
  { lage: "ohne Fragen", anruf: ausgehenderAnruf(6, { consults: [{ ...offeneRueckfrage(), questions: undefined }] }) },
  { lage: "nur aus Leerzeichen", anruf: ausgehenderAnruf(7, { consults: [offeneRueckfrage({ questions: [NUR_LEERZEICHEN] })] }) },
];

const ANRUFE = {
  offen: ausgehenderAnruf(8, { consults: [offeneRueckfrage()] }),
  wiederholt: ausgehenderAnruf(9, { consults: [offeneRueckfrage()] }),
  ohneRueckfrage: ausgehenderAnruf(10),
  eineFrage: ausgehenderAnruf(15, { consults: [offeneRueckfrage()] }),
  spaeterGefragt: ausgehenderAnruf(11),
  ohneKontext: ausgehenderAnruf(12, { context: {} }),
  leerzeichenUndFrage: ausgehenderAnruf(13, { consults: [offeneRueckfrage({ questions: [NUR_LEERZEICHEN, KLINGEL_FRAGE] })] }),
};
const ANRUFE_ERLAUBT = [...Object.values(ANRUFE), ...[...MIT_FRAGEN, ...OHNE_WIRKUNG].map(({ anruf }) => anruf)];

const ANRUF_GESPERRT = ausgehenderAnruf(14, { consults: [offeneRueckfrage()] });

const seedMit = (anrufe) => {
  const inbound = spawnSeedWartenderElCall({ callId: "call_7658_h3_inbound", bindungsToken: bindungsToken(0), answeredVorS: 2 });
  return { ...inbound, calls: [...inbound.calls, ...anrufe] };
};

const RUECKFRAGEN_SETZEN_SQL = "UPDATE call SET consults = $1::jsonb WHERE id = $2 RETURNING id";
const GESPRAECHSBEGINN_SQL = "SELECT el_bound_at FROM call WHERE id = $1";

async function setzeRueckfragen(srv, id, consults) {
  const { rows } = await srv.sql(RUECKFRAGEN_SETZEN_SQL, [JSON.stringify(consults), id]);
  assert.equal(rows.length, 1, `Vorbedingung: ${id} traegt seine Rueckfragen in der Datenbank`);
}

async function oeffneBeimStartGeschlosseneRueckfragen(srv, anrufe) {
  for (const { id, consults } of anrufe) if (consults?.length) await setzeRueckfragen(srv, id, consults);
}

async function eineMillisekundeNachGespraechsbeginn(srv, id) {
  const { rows } = await srv.sql(GESPRAECHSBEGINN_SQL, [id]);
  return new Date(Date.parse(rows[0].el_bound_at) + 1).toISOString();
}

async function mitServer(env, anrufe, lauf) {
  const srv = await starteHermesAufTestdatenbank({ env: { ...env, ...elInboundInitSpawnEnv(AGENT_ID) }, seed: seedMit(anrufe) });
  try {
    await oeffneBeimStartGeschlosseneRueckfragen(srv, anrufe);
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

async function init(srv, call, conversationId = `conv_${call.id}`) {
  const body = { agent_id: AGENT_ID, conversation_id: conversationId, called_number: call.from, sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: call.streamToken } };
  const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: JSON.stringify(body),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `Vorbedingung: der Init-Webhook bindet ${call.id} (${text})`);
  return JSON.parse(text).dynamic_variables;
}

function assertNenntOffeneFrageMitAbruf(variablen) {
  assert.equal(variablen.consult_available, "available");
  assert.ok(variablen.background.includes(KLINGEL_FRAGE), variablen.background);
  assert.ok(variablen.background.includes(GET_CONSULT), variablen.background);
}

test("K8: offene Klingel-Rueckfrage in der Init-Antwort, Rueckfrage erlaubt", async (ctx) => {
  await mitServer(RUECKFRAGE_ENV, ANRUFE_ERLAUBT, async (srv) => {
    const ohneRueckfrage = await init(srv, ANRUFE.ohneRueckfrage);

    await ctx.test("der Agent bekommt die offene Frage mit get_consult, der uebrige Hintergrund und alle Angaben bleiben", async () => {
      const variablen = await init(srv, ANRUFE.offen);
      assertNenntOffeneFrageMitAbruf(variablen);
      assert.ok(variablen.background.includes(ZUSAMMENFASSUNG), variablen.background);
      assert.deepEqual(Object.keys(variablen).sort(), DYNAMIC_VARIABLES_KEYS);
    });

    await ctx.test("fragt ElevenLabs noch einmal an, steht die offene Frage weiter im Hintergrund", async () => {
      const erster = await init(srv, ANRUFE.wiederholt);
      const wiederholung = await init(srv, ANRUFE.wiederholt);
      assertNenntOffeneFrageMitAbruf(wiederholung);
      assert.equal(wiederholung.background, erster.background);
    });

    for (const { lage, anruf, fragen } of MIT_FRAGEN)
      await ctx.test(`${lage}: der Agent erfaehrt jede Frage im Wortlaut und holt die Antwort mit get_consult`, async () => {
        const { background } = await init(srv, anruf);
        assert.deepEqual([...fragen, GET_CONSULT].filter((teil) => !background.includes(teil)), [], background);
      });

    for (const { lage, anruf } of OHNE_WIRKUNG)
      await ctx.test(`eine Rueckfrage, ${lage}, aendert den Hintergrund des Agenten nicht`, async () => {
        assert.equal((await init(srv, anruf)).background, ohneRueckfrage.background);
      });

    await ctx.test("eine Rueckfrage, erst nach Gespraechsbeginn gestellt, aendert den Hintergrund des Agenten nicht", async () => {
      const { spaeterGefragt } = ANRUFE;
      const vorDerFrage = await init(srv, spaeterGefragt);
      const askedAt = await eineMillisekundeNachGespraechsbeginn(srv, spaeterGefragt.id);
      await setzeRueckfragen(srv, spaeterGefragt.id, [offeneRueckfrage({ askedAt })]);
      assert.equal((await init(srv, spaeterGefragt)).background, vorDerFrage.background);
    });

    await ctx.test("ein leerer Eintrag neben einer echten Frage aendert den Hintergrund des Agenten nicht", async () => {
      assert.equal((await init(srv, ANRUFE.leerzeichenUndFrage)).background, (await init(srv, ANRUFE.eineFrage)).background);
    });

    await ctx.test("ohne Kontext und ohne Rueckfrage ist der Hintergrund des Agenten leer", async () => {
      assert.equal((await init(srv, ANRUFE.ohneKontext)).background, "");
    });
  });
});

test("K8: ist die Rueckfrage fuer den Mandanten gesperrt, erfaehrt der Agent, welcher Inhalt fehlt, und nichts von get_consult", async () => {
  await mitServer(RUECKFRAGE_GESPERRT_ENV, [ANRUF_GESPERRT], async (srv) => {
    const variablen = await init(srv, ANRUF_GESPERRT);
    assert.equal(variablen.consult_available, "unavailable");
    assert.ok(variablen.background.includes(KLINGEL_FRAGE), variablen.background);
    assert.ok(!variablen.background.includes(GET_CONSULT), variablen.background);
    assert.ok(!variablen.open_points.includes(GET_CONSULT), variablen.open_points);
    assert.deepEqual(Object.keys(variablen).sort(), DYNAMIC_VARIABLES_KEYS);
  });
});
