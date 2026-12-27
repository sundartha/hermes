import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, begruessungszeile, seedCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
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
const SPAETERE_FRAGE = "Darf ich auch das Wetter nennen?";
const KLINGEL_ANTWORT = "Meldung A";
const ZUSAMMENFASSUNG = "Der Auftraggeber moechte die Nachrichten des Tages hoeren.";
const GET_CONSULT = "get_consult";
const NUR_LEERZEICHEN = "   ";
const OFFENE_FRAGE_EINLEITUNG = "still unanswered: ";
const TOKEN_BREITE = 32;
const ABGEHOBEN_VOR_S = 2;
const DYNAMIC_VARIABLES_KEYS = "background call_limit_s callee callee_relation callee_timezone constraints consult_available eroeffnung eroeffnung_gesagt inbound_situation lookup_available mandate may_agree objective open_points opening_line owner_name owner_timezone situation task tenant_token today voicemail_line".split(" ");
const RUECKFRAGE_ENV = { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true", IN_CALL_CONSULT_ENABLED: "true" };
const RUECKFRAGE_GESPERRT_ENV = { CONSULT_ENABLED: "false", ASSISTANT_CONTEXT_ENABLED: "true", IN_CALL_CONSULT_ENABLED: "true" };

const VOR_DEM_INIT = "2026-01-01T09:58:00.000Z";
const BEANTWORTET_VOR_DEM_INIT = "2026-01-01T09:59:00.000Z";
const NACH_DEM_INIT = "2099-01-01T00:00:00.000Z";
const bindungsToken = (nummer) => String(nummer).padStart(TOKEN_BREITE, "0");

const FEHLT_KENNWORT = /missing/i;
const NICHTS_ERFINDEN_KENNWORT = /make anything up|invent/i;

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
  offenOhneKontext: ausgehenderAnruf(2, { context: {}, consults: [offeneRueckfrage()] }),
  zweiOffen: ausgehenderAnruf(3, {
    consults: [offeneRueckfrage(), offeneRueckfrage({ seq: 1, questions: [ZWEITE_KLINGEL_FRAGE] })],
  }),
  wiederholt: ausgehenderAnruf(4, { consults: [offeneRueckfrage()] }),
  ohneRueckfrage: ausgehenderAnruf(5),
  beantwortet: ausgehenderAnruf(6, { context: { summary: ZUSAMMENFASSUNG, key_facts: [KLINGEL_ANTWORT] }, consults: [beantworteteKlingelRueckfrage()] }),
  zwillingBeantwortet: ausgehenderAnruf(7, { context: { summary: ZUSAMMENFASSUNG, key_facts: [KLINGEL_ANTWORT] } }),
  nachDerGrenze: ausgehenderAnruf(8, { consults: [offeneRueckfrage({ questions: [SPAETERE_FRAGE], askedAt: NACH_DEM_INIT })] }),
  ohneFragezeit: ausgehenderAnruf(9, { consults: [offeneRueckfrage({ questions: [SPAETERE_FRAGE], askedAt: null })] }),
  ohneKontext: ausgehenderAnruf(10, { context: {} }),
  ohneFragenfeld: ausgehenderAnruf(11, { consults: [{ ...offeneRueckfrage(), questions: undefined }] }),
  nurLeerzeichen: ausgehenderAnruf(12, { consults: [offeneRueckfrage({ questions: [NUR_LEERZEICHEN] })] }),
  leerzeichenUndFrage: ausgehenderAnruf(13, { consults: [offeneRueckfrage({ questions: [NUR_LEERZEICHEN, KLINGEL_FRAGE] })] }),
};

const ANRUFE_GESPERRT = {
  offen: ausgehenderAnruf(21, { consults: [offeneRueckfrage()] }),
  ohneRueckfrage: ausgehenderAnruf(22),
  lage: ausgehenderAnruf(23),
};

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
  const srv = await starteHermesAufPglite({ env: { ...env, ...elInboundInitSpawnEnv(AGENT_ID) }, seed: seedMit(anrufe) });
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

function assertNenntOffeneFrageMitAbruf(variablen, frage = KLINGEL_FRAGE) {
  assert.equal(variablen.consult_available, "available", "Vorbedingung: die Rueckfrage ist fuer den Mandanten offen");
  assert.ok(variablen.background.includes(frage), `background nennt die offene Klingel-Rueckfrage woertlich: ${JSON.stringify(variablen.background)}`);
  assert.ok(variablen.background.includes(GET_CONSULT), `background weist an, vor dem abhaengigen Inhalt get_consult aufzurufen: ${JSON.stringify(variablen.background)}`);
}

test("K8: offene Klingel-Rueckfrage im background der Init-Antwort, Rueckfrage offen", async (ctx) => {
  await mitServer(RUECKFRAGE_ENV, ANRUFE, async (srv) => {
    await ctx.test("offene Klingel-Rueckfrage: background nennt die Frage woertlich und get_consult, die Schluessel bleiben", async () => {
      const variablen = await init(srv, ANRUFE.offen);
      assertNenntOffeneFrageMitAbruf(variablen);
      assert.ok(variablen.background.includes(ZUSAMMENFASSUNG), "der uebrige Hintergrund bleibt erhalten");
      assert.deepEqual(Object.keys(variablen).sort(), DYNAMIC_VARIABLES_KEYS);
    });

    await ctx.test("offene Klingel-Rueckfrage ohne sonstigen Hintergrund: background ist nicht leer und nennt die Frage", async () => {
      assertNenntOffeneFrageMitAbruf(await init(srv, ANRUFE.offenOhneKontext));
    });

    await ctx.test("zwei offene Klingel-Rueckfragen: background nennt beide Fragen woertlich", async () => {
      const variablen = await init(srv, ANRUFE.zweiOffen);
      assertNenntOffeneFrageMitAbruf(variablen, KLINGEL_FRAGE);
      assertNenntOffeneFrageMitAbruf(variablen, ZWEITE_KLINGEL_FRAGE);
    });

    await ctx.test("wiederholter Init nach der Bindung: die vor der Bindung gestellte offene Frage steht weiter im background", async () => {
      const erster = await init(srv, ANRUFE.wiederholt);
      assertNenntOffeneFrageMitAbruf(erster);
      const wiederholung = await init(srv, ANRUFE.wiederholt);
      assertNenntOffeneFrageMitAbruf(wiederholung);
      assert.equal(wiederholung.background, erster.background);
    });

    await ctx.test("ohne offene Klingel-Rueckfrage ist background Zeichen fuer Zeichen wie beim Anruf ohne Rueckfrage", async () => {
      const ohneRueckfrage = await init(srv, ANRUFE.ohneRueckfrage);
      assert.ok(!ohneRueckfrage.background.includes(GET_CONSULT), ohneRueckfrage.background);
      assert.equal((await init(srv, ANRUFE.nachDerGrenze)).background, ohneRueckfrage.background, "eine nach dem Inhaltsbau gestellte Rueckfrage ist keine Klingel-Rueckfrage");
      assert.equal((await init(srv, ANRUFE.ohneFragezeit)).background, ohneRueckfrage.background, "eine Rueckfrage ohne lesbares askedAt ist keine Klingel-Rueckfrage");
      assert.equal((await init(srv, ANRUFE.beantwortet)).background, (await init(srv, ANRUFE.zwillingBeantwortet)).background, "eine beantwortete Klingel-Rueckfrage aendert background nicht");
      assert.equal((await init(srv, ANRUFE.ohneKontext)).background, "");
      assert.equal((await init(srv, ANRUFE.ohneFragenfeld)).background, ohneRueckfrage.background, "eine offene Klingel-Rueckfrage ohne Feld questions fuegt keine Zeile hinzu");
    });

    await ctx.test("offene Klingel-Rueckfrage nur aus Leerzeichen: background ist Zeichen fuer Zeichen wie beim Anruf ohne Rueckfrage", async () => {
      const ohneRueckfrage = await init(srv, ANRUFE.ohneRueckfrage);
      const variablen = await init(srv, ANRUFE.nurLeerzeichen);
      assert.equal(variablen.consult_available, "available", "Vorbedingung: die Rueckfrage ist fuer den Mandanten offen");
      assert.equal(variablen.background, ohneRueckfrage.background, "eine Frage nur aus Leerzeichen ist keine lesbare offene Frage und fuegt keine Zeile mit get_consult hinzu");
    });

    await ctx.test("offene Klingel-Rueckfrage aus Leerzeichen und echter Frage: background nennt nur die echte Frage", async () => {
      const variablen = await init(srv, ANRUFE.leerzeichenUndFrage);
      assertNenntOffeneFrageMitAbruf(variablen);
      assert.ok(variablen.background.includes(`${OFFENE_FRAGE_EINLEITUNG}${KLINGEL_FRAGE}`), `die Fragenliste beginnt direkt mit der echten Frage, ohne leeren Eintrag: ${JSON.stringify(variablen.background)}`);
    });
  });
});

test("K8: offene Klingel-Rueckfrage im background der Init-Antwort, Rueckfrage fuer den Mandanten gesperrt", async (ctx) => {
  await mitServer(RUECKFRAGE_GESPERRT_ENV, ANRUFE_GESPERRT, async (srv) => {
    await ctx.test("gesperrte Rueckfrage: background nennt den fehlenden Inhalt ohne get_consult", async () => {
      const ohneRueckfrage = await init(srv, ANRUFE_GESPERRT.ohneRueckfrage);
      const variablen = await init(srv, ANRUFE_GESPERRT.offen);
      assert.equal(variablen.consult_available, "unavailable", "Vorbedingung: die Rueckfrage ist fuer den Mandanten gesperrt");
      assert.notEqual(variablen.background, ohneRueckfrage.background, "background nennt bei gesperrter Rueckfrage, dass der erfragte Inhalt fehlt");
      assert.ok(variablen.background.includes(KLINGEL_FRAGE), `background nennt den fehlenden Inhalt ueber die offene Frage: ${JSON.stringify(variablen.background)}`);
      assert.ok(!variablen.background.includes(GET_CONSULT), `bei gesperrter Rueckfrage nennt background get_consult nicht: ${JSON.stringify(variablen.background)}`);
      assert.ok(!FEHLT_KENNWORT.test(ohneRueckfrage.background) && !NICHTS_ERFINDEN_KENNWORT.test(ohneRueckfrage.background), "Vorbedingung: ohne offene Klingel-Rueckfrage sagt background nichts zum fehlenden Inhalt");
      assert.match(variablen.background, FEHLT_KENNWORT, "bei gesperrter Rueckfrage sagt background offen, dass der erfragte Inhalt fehlt");
      assert.match(variablen.background, NICHTS_ERFINDEN_KENNWORT, "bei gesperrter Rueckfrage verbietet background, den fehlenden Inhalt zu erfinden");
      assert.deepEqual(Object.keys(variablen).sort(), DYNAMIC_VARIABLES_KEYS);
    });

    await ctx.test("gesperrte Rueckfrage: Der Agent verspricht, offene Fragen auszurichten, und erfährt nichts von get_consult", async () => {
      const { situation, open_points: openPoints } = await init(srv, ANRUFE_GESPERRT.lage);
      assert.deepEqual(
        { situation, openPoints },
        {
          situation: "You called +491737250000 on behalf of Jonas Beispiel.",
          openPoints:
            "Jonas Beispiel cannot be reached during this call. When something is open, simply say that you will pass it on and Jonas Beispiel will get back to them, and carry on. They have the number. look_up (now unavailable) tells you any public fact.",
        },
      );
    });
  });
});
