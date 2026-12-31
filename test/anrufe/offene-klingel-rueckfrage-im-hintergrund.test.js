import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { dynamicVariables } from "../../src/elevenlabs/outbound.js";
import { begruessungAus } from "../../src/i18n/eingang.ts";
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

const INIT = "2026-01-01T10:00:00.000Z";
const FUENF_SEKUNDEN_NACH_DEM_INIT = "2026-01-01T10:00:05.000Z";
const EINE_MINUTE_NACH_DEM_INIT = "2026-01-01T10:01:00.000Z";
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

const ANRUFE = {
  offen: ausgehenderAnruf(1, { consults: [offeneRueckfrage()] }),
  wiederholt: ausgehenderAnruf(2, { consults: [offeneRueckfrage()] }),
};

const ANRUFE_GESPERRT = { offen: ausgehenderAnruf(3, { consults: [offeneRueckfrage()] }) };

const hintergrund = ({ consults = [], context = { summary: ZUSAMMENFASSUNG } } = {}) =>
  dynamicVariables({
    call: { to: ANGERUFENER, goal: OBJECTIVE, elBoundAt: INIT, context, consults },
    owner: "Jonas Beispiel",
    begruessung: begruessungAus(null),
    openingLine: BEGRUESSUNGSZEILE.openingLine,
    time: { ownerZone: "Europe/Berlin", today: "2026-01-01" },
    consultAllowed: true,
    lookupAllowed: false,
    tenantToken: "",
    environment: "production",
  }).background;

const uhrNachDemInit = (t) => t.mock.timers.enable({ apis: ["Date"], now: Date.parse(EINE_MINUTE_NACH_DEM_INIT) });

for (const { lage, angaben, fragen } of [
  { lage: "eine offene Rueckfrage aus der Klingelzeit", angaben: { consults: [offeneRueckfrage()] }, fragen: [KLINGEL_FRAGE] },
  { lage: "eine offene Rueckfrage ohne sonstigen Hintergrund", angaben: { context: {}, consults: [offeneRueckfrage()] }, fragen: [KLINGEL_FRAGE] },
  {
    lage: "zwei offene Rueckfragen",
    angaben: { consults: [offeneRueckfrage(), offeneRueckfrage({ seq: 1, questions: [ZWEITE_KLINGEL_FRAGE] })] },
    fragen: [KLINGEL_FRAGE, ZWEITE_KLINGEL_FRAGE],
  },
])
  test(`K8: ${lage}: der Agent erfaehrt jede Frage im Wortlaut und holt die Antwort mit get_consult`, (t) => {
    uhrNachDemInit(t);
    const text = hintergrund(angaben);
    assert.deepEqual([...fragen, GET_CONSULT].filter((teil) => !text.includes(teil)), [], text);
  });

for (const { lage, consult } of [
  { lage: "erst nach Gespraechsbeginn gestellt", consult: offeneRueckfrage({ askedAt: FUENF_SEKUNDEN_NACH_DEM_INIT }) },
  { lage: "ohne lesbaren Zeitpunkt", consult: offeneRueckfrage({ askedAt: null }) },
  { lage: "schon beantwortet", consult: beantworteteKlingelRueckfrage() },
  { lage: "abgelaufen", consult: { ...offeneRueckfrage(), status: "expired" } },
  { lage: "ohne Fragen", consult: { ...offeneRueckfrage(), questions: undefined } },
  { lage: "nur aus Leerzeichen", consult: offeneRueckfrage({ questions: [NUR_LEERZEICHEN] }) },
])
  test(`K8: eine Rueckfrage, ${lage}, aendert den Hintergrund des Agenten nicht`, (t) => {
    uhrNachDemInit(t);
    assert.equal(hintergrund({ consults: [consult] }), hintergrund());
  });

test("K8: ein leerer Eintrag neben einer echten Frage aendert den Hintergrund des Agenten nicht", (t) => {
  uhrNachDemInit(t);
  assert.equal(hintergrund({ consults: [offeneRueckfrage({ questions: [NUR_LEERZEICHEN, KLINGEL_FRAGE] })] }), hintergrund({ consults: [offeneRueckfrage()] }));
});

test("K8: ohne Kontext und ohne Rueckfrage ist der Hintergrund des Agenten leer", () => {
  assert.equal(hintergrund({ context: {} }), "");
});

const seedMit = (anrufe) => {
  const inbound = spawnSeedWartenderElCall({ callId: "call_7658_h3_inbound", bindungsToken: bindungsToken(0), answeredVorS: 2 });
  return { ...inbound, calls: [...inbound.calls, ...Object.values(anrufe)] };
};

const RUECKFRAGEN_WIEDERHERSTELLEN_SQL = "UPDATE call SET consults = $1::jsonb WHERE id = $2 RETURNING id";

async function oeffneGeseedeteKlingelRueckfragen(srv, anrufe) {
  const mitOffenerRueckfrage = Object.values(anrufe).filter((anruf) => (anruf.consults ?? []).some((consult) => consult.status === "open"));
  for (const anruf of mitOffenerRueckfrage) {
    const { rows } = await srv.sql(RUECKFRAGEN_WIEDERHERSTELLEN_SQL, [JSON.stringify(anruf.consults), anruf.id]);
    assert.equal(rows.length, 1, `Vorbedingung: ${anruf.id} traegt nach dem Start seine offene Klingel-Rueckfrage`);
  }
}

async function mitServer(env, anrufe, lauf) {
  const srv = await starteHermesAufTestdatenbank({ env: { ...env, ...elInboundInitSpawnEnv(AGENT_ID) }, seed: seedMit(anrufe) });
  try {
    await oeffneGeseedeteKlingelRueckfragen(srv, anrufe);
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
  await mitServer(RUECKFRAGE_ENV, ANRUFE, async (srv) => {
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
  });
});

test("K8: ist die Rueckfrage fuer den Mandanten gesperrt, erfaehrt der Agent, welcher Inhalt fehlt, und nichts von get_consult", async () => {
  await mitServer(RUECKFRAGE_GESPERRT_ENV, ANRUFE_GESPERRT, async (srv) => {
    const variablen = await init(srv, ANRUFE_GESPERRT.offen);
    assert.equal(variablen.consult_available, "unavailable");
    assert.ok(variablen.background.includes(KLINGEL_FRAGE), variablen.background);
    assert.ok(!variablen.background.includes(GET_CONSULT), variablen.background);
    assert.ok(!variablen.open_points.includes(GET_CONSULT), variablen.open_points);
    assert.deepEqual(Object.keys(variablen).sort(), DYNAMIC_VARIABLES_KEYS);
  });
});
