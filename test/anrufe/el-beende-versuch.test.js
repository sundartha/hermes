import { EventEmitter } from "node:events";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { beendeAnruf, billThunk, elevenLabsHangUpAction, erzeugeTexte, hangUpAction, makeCallLifecycle } from "../../src/anrufe/eingang.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { neueAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";
import { makeCallRoutes } from "../../src/anrufe/routen/api-calls.ts";
import { cappedEndedAtMs, classifyCallTime } from "../../src/store/state-ops.js";
import { VOICE_ENGINE } from "../../src/config.ts";
import { ELEVENLABS_HOECHSTDAUER_S } from "../../src/begriffe/anrufe.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { MS_PER_SECOND } from "../../src/utils/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { baueElMitStore, isoVor, leererZustand, seedAusgehenderElCall } from "../_iel-inbound-harness.js";
import { GELOESCHT, starteElAttrappe } from "../abrechnung/elevenlabs-gespraeche-attrappe.js";
import { storeOpsFacade, withFetch } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { CONVERSATION_DONE_WITH_ANALYSIS, CONVERSATION_DONE_WITH_DATA_COLLECTION, CONVERSATION_IN_PROGRESS, ERROR_ENVELOPES } from "../fixtures/elevenlabs-conversations.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { fuegeBestandszeileEin } from "../gemeinsam/testdatenbank-bestand.js";
import { vorspannDiAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";
import { uhrStellen, uhrVorstellen } from "../helpers/test-uhr.js";
import { ENDE_SQL } from "./leitung-nachfrage-attrappe.js";

const { makeElevenLabsOutbound } = elevenlabsOutbound();

const ACCOUNT = { apiKey: "test-key", apiBase: "https://el.test" };
const CONV_ID = "conv_1";
const HTTP_OK = 200;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVER_ERROR = 500;
const ONE_HOUR_MS = 3600000;
const ABBRUCH_FRIST_MS = 10_000;
const elConfig = () => withConfigNamespaces({ elevenLabsOutbound: ACCOUNT });

function spyStore(call) {
  const order = [];
  const unklarGruende = [];
  return {
    order,
    unklarGruende,
    getCall: () => call,
    leseCall: async () => call,
    addTranscript: () => order.push("addTranscript"),
    recordProviderCallResult: () => order.push("recordProviderCallResult"),
    recordProviderCollectedFields: () => order.push("recordProviderCollectedFields"),
    recordCalleeConfirmedTimezone: () => {},
    recordSipCallId: () => {},
    recordElDetectorCounts: () => {},
    recordFromRegistrationSource: () => {},
    recordActualSender: () => {},
    trueUpAnsweredAt: () => order.push("trueUpAnsweredAt"),
    recordAnsweredUnclearReason: (_id, grund) => {
      order.push("recordAnsweredUnclearReason");
      unklarGruende.push(grund);
    },
    recordFailureReason: () => {},
  };
}

function makeOutbound(store) {
  return makeElevenLabsOutbound({
    texte: erzeugeTexte(),
    store,
    config: elConfig(),
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    billThunk: () => () => {},
    finishCall: () => {},
  });
}

test("endActiveCall: Ergebnisabruf scheitert -> Persistenz entfaellt, der Loeschversuch laeuft TROTZDEM", async () => {
  const call = { id: "call_2", elevenlabsConversationId: CONV_ID, endedAt: null };
  const store = spyStore(call);
  const el = makeOutbound(store);
  const methods = [];
  await withFetch(async (_url, init) => {
    methods.push(init.method);
    if (init.method === "GET") throw new Error("provider timeout");
    return { ok: false, status: HTTP_SERVER_ERROR };
  }, () => el.endActiveCall(call.id));
  assert.deepEqual(methods, ["GET", "DELETE"], "der Loeschversuch bleibt NICHT aus, nur weil der Abruf scheiterte");
  assert.deepEqual(store.order, [], "ohne Ergebnis gibt es nichts zu persistieren");
});

test("endActiveCall: unbekannter Anruf -> kein Fehler und kein Netzzugriff", async () => {
  const store = { ...spyStore(null), getCall: () => undefined, leseCall: async () => undefined };
  const el = makeOutbound(store);
  const methoden = [];
  await withFetch(async (_url, init) => {
    methoden.push(init.method);
    return { ok: true, status: HTTP_OK };
  }, () => el.endActiveCall("call_unbekannt"));
  assert.deepEqual(methoden, []);
  assert.deepEqual(store.order, []);
});

test("endActiveCall: Ein Anruf ohne ElevenLabs-Kennung schickt beim Abbruch keine Anfrage an ElevenLabs", async () => {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: 60, mitGespraech: false });
  const methoden = [];
  await withFetch(async (_url, init) => {
    methoden.push(init.method);
    return { ok: true, status: HTTP_OK, json: async () => GESPRAECH_MIT_30_SEKUNDEN };
  }, () => baueElMitStore(storeOpsFacade(state)).endActiveCall(call.id));
  assert.deepEqual(methoden, []);
});

async function withAbortSignalTimeoutSpy(run) {
  const original = AbortSignal.timeout;
  const calls = [];
  AbortSignal.timeout = (ms) => {
    calls.push(ms);
    return original.call(AbortSignal, ms);
  };
  try {
    await run();
  } finally {
    AbortSignal.timeout = original;
  }
  return calls;
}

test("S1-3: endActiveCall gibt BEIDEN Anbieter-Aufrufen 10 s Frist statt der 120s-Bestandsfrist", async () => {
  const call = { id: "call_timeout", elevenlabsConversationId: CONV_ID, endedAt: "2026-08-15T10:00:00.000Z" };
  const store = spyStore(call);
  const el = makeOutbound(store);
  const timeoutCalls = await withAbortSignalTimeoutSpy(() =>
    withFetch(
      async (_url, init) => {
        if (init.method === "GET")
          return {
            ok: true,
            status: HTTP_OK,
            json: async () => ({
              status: "done",
              transcript: [],
              metadata: { call_duration_secs: 30 },
              analysis: {},
            }),
          };
        return { ok: true, status: HTTP_OK };
      },
      () => el.endActiveCall(call.id),
    ),
  );
  assert.deepEqual(
    timeoutCalls,
    [ABBRUCH_FRIST_MS, ABBRUCH_FRIST_MS],
    "BEIDE Anbieter-Aufrufe des Abbruch-Pfades (GET Ergebnisabruf, DELETE Loeschversuch) nutzen die kurze Abbruch-Frist",
  );
});

test("elevenLabsHangUpAction: EL-Call (elevenlabsConversationId gesetzt) -> Thunk ruft endActiveCall(call.id)", async () => {
  const seen = [];
  const thunk = elevenLabsHangUpAction(async (id) => seen.push(id), {
    id: "call_x",
    elevenlabsConversationId: CONV_ID,
  });
  assert.equal(typeof thunk, "function");
  await thunk();
  assert.deepEqual(seen, ["call_x"]);
});

test("elevenLabsHangUpAction: kein elevenlabsConversationId -> null (fail-safe, wie hangUpAction ohne Handle)", () => {
  assert.equal(elevenLabsHangUpAction(async () => {}, { id: "call_x" }), null);
});

function elShapedCall(id) {
  return {
    id,
    status: "active",
    provider: "telnyx",
    elevenlabsConversationId: CONV_ID,
    startedAt: new Date(Date.now() - ONE_HOUR_MS).toISOString(),
    maxDurationS: 60,
  };
}

test("Max-Dauer-Cap: ein EL-Call loest jetzt den EL-Beende-Versuch aus (vorher: nichts)", async () => {
  const call = elShapedCall("call_cap_el");
  const endCalls = [];
  const store = {
    bewachteAnrufe: () => [call],
    getCall: (id) => (id === call.id ? call : null),
    setCallEndedAt: (id, status, endedAtIso) => {
      call.status = status;
      call.endedAt = endedAtIso;
      return call;
    },
    recordFailureReason: () => {},
  };
  let billed;
  const billedP = new Promise((resolve) => (billed = resolve));
  const lifecycle = makeCallLifecycle({
    store,
    config: withConfigNamespaces({ voiceEngine: VOICE_ENGINE.BUDGET }),
    finishCall: () => billed(),
    releaseReserve: () => {},
    voiceControl: () => ({ async endCall() {}, async endCallViaCallControl() {} }),
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    hangUpAction,
    elevenLabsHangUpAction,
    endActiveCall: async (id) => endCalls.push(id),
    billThunk,
    reattachActiveCallCore: () => ({ call: null, logUnknown: false }),
    cappedEndedAtMs,
    classifyCallTime,
  });
  await lifecycle.terminateExpiredCall(call);
  await billedP;
  assert.deepEqual(endCalls, [call.id], "der EL-Beende-Versuch lief genau einmal fuer den EL-Call");
});

function baseRouteDeps(store, extra) {
  return {
    store,
    config: withConfigNamespaces({ multiTenant: false, elevenLabsOutbound: { enabled: true } }),
    audit: () => {},
    outboundGates: [],
    voiceControl: () => ({ async endCall() {}, async endCallViaCallControl() {} }),
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    hangUpAction,
    billThunk,
    finishCall: () => {},
    arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
    tenant: { requestTenant: () => null, requireTenant: () => null, tenantOwnsCall: () => true },
    consultDelivery: { waitForEvent: async () => ({}) },
    internalIdentity: () => null,
    OWNER_ID: "owner",
    ...vorspannDiAttrappe(),
    ...extra,
  };
}

async function postCancel(deps, callId) {
  const app = express();
  app.use(express.json());
  app.use(makeCallRoutes(deps));
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls/${callId}/cancel`, {
      method: "POST",
    });
    return { status: res.status, body: await res.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("cancel_call: EL-Call loest den Beende-Versuch aus UND behauptet keinen Leitungs-Abbruch (nennt N)", async () => {
  const call = { ...elShapedCall("call_cancel_el"), maxDurationS: undefined };
  const store = {
    getCall: (id) => (id === call.id ? call : null),
    beendeAnrufEinmal: async (id, { status }) => {
      call.status = status;
      return call;
    },
  };
  const endCalls = [];
  const { status, body } = await postCancel(
    baseRouteDeps(store, { elevenLabsHangUpAction, endActiveCall: async (id) => endCalls.push(id) }),
    call.id,
  );
  assert.equal(status, HTTP_OK);
  assert.deepEqual(endCalls, [call.id], "der Beende-Versuch lief (heute: ueberhaupt nicht)");
  assert.equal(body.status, "cancelled", "Datensatz storniert");
  assert.equal(body.line_hangup_confirmed, false, "keine Behauptung, die Leitung sei bestaetigt unten");
  assert.equal(body.max_line_s, ELEVENLABS_HOECHSTDAUER_S, "nennt die Obergrenze statt zu schweigen");
});

test("cancel_call: max_line_s nennt die eigene Hoechstdauer des Anrufs, auch ueber 600 s", async () => {
  for (const maxDurationS of [180, 1800]) {
    const call = { ...elShapedCall(`call_cancel_el_${maxDurationS}`), maxDurationS };
    const store = {
      getCall: (id) => (id === call.id ? call : null),
      beendeAnrufEinmal: async (id, { status }) => {
        call.status = status;
        return call;
      },
    };
    const { body } = await postCancel(baseRouteDeps(store, { elevenLabsHangUpAction, endActiveCall: async () => {} }), call.id);
    assert.equal(body.max_line_s, maxDurationS, "die Leitung haelt laengstens so lange wie die Hoechstdauer des Anrufs");
  }
});

test("cancel_call: Telnyx-Call bleibt bei der reinen Kurzantwort (kein EL-Feld, kein EL-Versuch)", async () => {
  const call = { id: "call_cancel_tx", status: "active", provider: "telnyx", twilioSid: "CA_1" };
  const store = {
    getCall: (id) => (id === call.id ? call : null),
    beendeAnrufEinmal: async (id, { status }) => {
      call.status = status;
      return call;
    },
  };
  const endCalls = [];
  const { body } = await postCancel(
    baseRouteDeps(store, { elevenLabsHangUpAction, endActiveCall: async (id) => endCalls.push(id) }),
    call.id,
  );
  assert.deepEqual(body, { status: "cancelled" }, "byte-identisch zum Telnyx-Bestand");
  assert.equal(endCalls.length, 0, "kein EL-Versuch fuer einen Telnyx-Call");
});

test("S1-4: EL-Anruf OHNE Kennung (noch in der Klingelphase) bekommt trotzdem die ehrliche Antwortform", async () => {
  const call = { ...elShapedCall("call_cancel_el_ringing"), elevenlabsConversationId: null, maxDurationS: undefined };
  const store = {
    getCall: (id) => (id === call.id ? call : null),
    beendeAnrufEinmal: async (id, { status }) => {
      call.status = status;
      return call;
    },
  };
  const endCalls = [];
  const { status, body } = await postCancel(
    baseRouteDeps(store, { elevenLabsHangUpAction, endActiveCall: async (id) => endCalls.push(id) }),
    call.id,
  );
  assert.equal(status, HTTP_OK);
  assert.equal(endCalls.length, 0, "keine Kennung -> kein Griff auf das Gespraech, kein Versuch");
  assert.equal(body.status, "cancelled", "Datensatz storniert");
  assert.equal(body.line_hangup_confirmed, false);
  assert.equal(body.max_line_s, ELEVENLABS_HOECHSTDAUER_S);
  assert.equal(
    body.hangup_attempted,
    false,
    "sagt AUSDRUECKLICH: kein Griff auf das Gespraech - nicht nur schweigen wie die alte Kurzantwort",
  );
});

test("S1-4: hangUpAction() wird GENAU EINMAL ausgewertet (vorher zweimal identisch aufgerufen)", async () => {
  const call = { id: "call_cancel_tx2", status: "active", provider: "telnyx", twilioSid: "CA_2" };
  const store = {
    getCall: (id) => (id === call.id ? call : null),
    beendeAnrufEinmal: async (id, { status }) => {
      call.status = status;
      return call;
    },
  };
  let evaluations = 0;
  const spyHangUpAction = (...args) => {
    evaluations++;
    return hangUpAction(...args);
  };
  await postCancel(baseRouteDeps(store, { hangUpAction: spyHangUpAction }), call.id);
  assert.equal(evaluations, 1, "hangUpAction darf nur einmal ausgewertet werden, nicht zweimal identisch");
});

test("S1-5: fehlt elevenLabsHangUpAction in der Verdrahtung, sagt die Antwort auf cancel_call, dass kein Auflegen versucht wurde", async () => {
  const call = elShapedCall("call_cancel_el_not_wired");
  const store = {
    getCall: (id) => (id === call.id ? call : null),
    beendeAnrufEinmal: async (id, { status }) => {
      call.status = status;
      return call;
    },
  };
  const { body } = await postCancel(baseRouteDeps(store), call.id);
  assert.deepEqual({ status: body.status, hangup_attempted: body.hangup_attempted }, { status: "cancelled", hangup_attempted: false });
});

test("totaler Anbieter-Ausfall (GET und DELETE scheitern) -> Datensatz wird TROTZDEM storniert+gebucht", async () => {
  const call = { id: "call_failsoft", elevenlabsConversationId: CONV_ID, endedAt: null };
  const store = spyStore(call);
  const el = makeOutbound(store);
  const order = [];
  await withFetch(
    async () => {
      throw new Error("provider down");
    },
    () =>
      neueAbrechnungsverfolgung().terminateAndBillCall({
        persistEnd: () => order.push("persistEnd"),
        hangUp: elevenLabsHangUpAction(el.endActiveCall, call),
        bill: () => order.push("bill"),
      }),
  );
  assert.deepEqual(order, ["persistEnd", "bill"], "Storno+Buchung laufen trotz totalem Anbieter-Ausfall");
});

const GESPRAECH_MIT_30_SEKUNDEN = { status: "done", transcript: [{ role: "agent", message: "Guten Tag" }], metadata: { call_duration_secs: 30 }, analysis: {} };

for (const { fall, endedAt } of [
  { fall: "ohne endedAt", endedAt: undefined },
  { fall: "mit unlesbarem endedAt", endedAt: "kein-iso-datum" },
]) {
  test(`S2: Abbruch eines Anrufs ${fall}, ElevenLabs meldet 30 s: das Transkript ist gespeichert, der Grund call_duration_secs_unusable steht am Anruf, und das Gespraech wird geloescht`, async () => {
    const state = leererZustand();
    const call = seedAusgehenderElCall(state, { answeredVorS: 60, mitGespraech: true });
    call.endedAt = endedAt;
    const methoden = [];
    await withFetch(async (_url, init) => {
      methoden.push(init.method);
      return { ok: true, status: HTTP_OK, json: async () => GESPRAECH_MIT_30_SEKUNDEN };
    }, () => baueElMitStore(storeOpsFacade(state)).endActiveCall(call.id));
    assert.deepEqual(call.transcript.map(({ role, text }) => [role, text]), [["agent", "Guten Tag"]]);
    assert.equal(call.answeredUnclearReason, "call_duration_secs_unusable");
    assert.deepEqual(methoden, ["GET", "DELETE"]);
  });
}

for (const datei of AGENT_DATEIEN) {
  test(`EL-Hoechstwert ${datei}: die Obergrenze fuer cancel_call ist an die Hoechstdauer des Agenten gebunden`, () => {
    const sollWert = agentKonfig(datei).conversation.max_duration_seconds;
    assert.equal(ELEVENLABS_HOECHSTDAUER_S, sollWert, `cancel_call nennt eine andere Obergrenze als ${datei}`);
  });
}

const ZEITGRENZE_MS = 120_000;
const POLL_ZOMBIE_MARGIN_S = 60;

test("Poll-Obergrenze: ein Call aelter als ELEVENLABS_HOECHSTDAUER_S terminiert statt endlos weiter zu pollen (Anbieter bleibt unerreichbar)", { timeout: ZEITGRENZE_MS }, async (t) => {
  const laengstAbgelaufen = new Date(
    Date.now() - (ELEVENLABS_HOECHSTDAUER_S + POLL_ZOMBIE_MARGIN_S) * MS_PER_SECOND,
  ).toISOString();
  const call = {
    id: "call_zombie_poll",
    status: "active",
    elevenlabsConversationId: CONV_ID,
    answeredAt: laengstAbgelaufen,
    startedAt: laengstAbgelaufen,
    endedAt: null,
  };
  const store = {
    ...spyStore(call),
    load: () => ({ calls: [call] }),
    setCallEndedAt: (_id, status, endedAtIso) => {
      call.status = status;
      call.endedAt = endedAtIso;
      return call;
    },
  };
  let billed = false;
  const abrechnung = new EventEmitter();
  const el = makeElevenLabsOutbound({
    texte: erzeugeTexte(),
    store,
    config: elConfig(),
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    billThunk: () => () => {
      billed = true;
      abrechnung.emit("aenderung", "abrechnung");
    },
    finishCall: () => {},
  });
  await withFetch(
    async () => ({ ok: false, status: HTTP_UNPROCESSABLE }),
    async () => {
      await el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [abrechnung] }, () => billed);
    },
  );
  assert.equal(call.status, "failed", "terminiert statt endlos weiterzupollen");
  assert.ok(billed, "die Buchungskette laeuft auch fuer den Zombie-Zweig der Poll-Obergrenze");
});

const ABFRAGE_ABSTAND_MS = 5_000;
const ABGEHOBEN_VOR_S = 90;
const MINUTEN_BEI_90_S = 2;

describe("Hermes auf der Testdatenbank, ElevenLabs nachgebaut", { timeout: ZEITGRENZE_MS }, () => {
  let elevenLabs;
  let srv;
  let testUhrMs;

  before(async () => {
    elevenLabs = await starteElAttrappe();
    srv = await starteHermesAufTestdatenbank({
      env: { ELEVENLABS_API_BASE: elevenLabs.url, ELEVENLABS_API_KEY: "test-key", ELEVENLABS_RESULT_POLL_MS: String(ABFRAGE_ABSTAND_MS) },
    });
    await srv.hintergrund.anhalten();
    testUhrMs = Date.parse(isoVor(0));
    await uhrStellen(srv, isoVor(0, testUhrMs));
  });

  after(async () => {
    await srv?.stop();
    await elevenLabs?.close();
  });

  async function laufendesGespraech(id) {
    const abgehoben = isoVor(ABGEHOBEN_VOR_S, testUhrMs);
    const werte = { ...elShapedCall(id), tenantId: BOOTSTRAP_TENANT_ID, direction: "outbound", costProfile: KOSTENPROFIL.EL_CONVAI_SIP, streamToken: `token-${id}`, from: "+15005550006", to: "+4915112345678", language: "de", startedAt: abgehoben, answeredAt: abgehoben, maxDurationS: 3600, elevenlabsConversationId: `conv_${id}` };
    await fuegeBestandszeileEin({ query: srv.sql }, "calls", { werte, pfad: id });
    return { id, gespraechId: `conv_${id}` };
  }

  async function gespeichert(id) {
    const { rows } = await srv.sql(ENDE_SQL, [id]);
    const { status, failure_reason: grund, buchungen, minuten } = rows[0];
    return { status, grund, buchungen, minuten };
  }

  const amAnruf = async (id, spalten) => (await srv.sql(`SELECT ${spalten} FROM call WHERE id = $1`, [id])).rows[0];
  const termin = (id) => amAnruf(id, "appointment_date, appointment_time");
  const grundDerUnklarenAnnahme = async (id) => (await amAnruf(id, "answered_unclear_reason")).answered_unclear_reason;

  const brichAb = (id) => abrufMitFrist(`${srv.localUrl}/api/calls/${id}/cancel`, { method: "POST" });

  const STORNIERT_UND_GEBUCHT = { status: "cancelled", grund: null, buchungen: 1, minuten: MINUTEN_BEI_90_S };
  const NOCH_IM_GESPRAECH = { status: HTTP_OK, koerper: CONVERSATION_IN_PROGRESS };

  for (const { fall, id, loeschAntwort, versuche } of [
    { fall: "lehnt ElevenLabs das Loeschen mit 422 ab", id: "call_loeschen_422", loeschAntwort: { status: HTTP_UNPROCESSABLE, koerper: {} }, versuche: [422] },
    { fall: "beantwortet ElevenLabs das Loeschen mit 500", id: "call_loeschen_500", loeschAntwort: { status: HTTP_SERVER_ERROR, koerper: {} }, versuche: [500] },
    { fall: "bricht die Verbindung beim Loeschen ab", id: "call_loeschen_netzfehler", loeschAntwort: { abbruch: true }, versuche: [null] },
  ])
    test(`Abbruch durch den Kunden: ${fall}, ist der Anruf trotzdem storniert und einmal gebucht, und der Loeschbefehl kam an`, async () => {
      const { gespraechId } = await laufendesGespraech(id);
      elevenLabs.antworte(gespraechId, NOCH_IM_GESPRAECH);
      elevenLabs.antworteAufLoeschen(gespraechId, loeschAntwort);

      assert.equal((await brichAb(id)).status, HTTP_OK);
      await srv.hintergrund.abwarten();

      assert.deepEqual(await gespeichert(id), STORNIERT_UND_GEBUCHT);
      assert.deepEqual(elevenLabs.loeschungen(gespraechId), versuche);
    });

  test("Abbruch durch den Kunden: Der vereinbarte Termin ist schon gespeichert, wenn Hermes das Gespraech bei ElevenLabs loescht, und bleibt es danach", async () => {
    const { id, gespraechId } = await laufendesGespraech("call_erst_holen");
    elevenLabs.antworte(gespraechId, { status: HTTP_OK, koerper: CONVERSATION_DONE_WITH_DATA_COLLECTION });
    const beimLoeschen = [];
    elevenLabs.antworteAufLoeschen(gespraechId, { ...GELOESCHT, vorher: async () => beimLoeschen.push(await termin(id)) });

    assert.equal((await brichAb(id)).status, HTTP_OK);
    await srv.hintergrund.abwarten();

    const vereinbart = { appointment_date: "March 3", appointment_time: "2:30 PM" };
    assert.deepEqual(beimLoeschen, [vereinbart], "der Termin steht in der Datenbank, wenn der Loeschbefehl ankommt");
    assert.deepEqual(await termin(id), vereinbart);
    assert.deepEqual(elevenLabs.loeschungen(gespraechId), [200]);
  });

  test("Abbruch durch den Kunden: nennt ElevenLabs keine Gespraechsdauer, ist der Anruf storniert, ab dem Abheben gebucht und bei ElevenLabs geloescht, und am Anruf steht, dass die Dauer fehlt", async () => {
    const { id, gespraechId } = await laufendesGespraech("call_ohne_dauer");
    elevenLabs.antworte(gespraechId, { status: HTTP_OK, koerper: { status: "done", transcript: [], metadata: {}, analysis: {} } });

    assert.equal((await brichAb(id)).status, HTTP_OK);
    await srv.hintergrund.abwarten();

    assert.deepEqual(await gespeichert(id), STORNIERT_UND_GEBUCHT);
    assert.equal(await grundDerUnklarenAnnahme(id), "call_duration_secs_unusable");
    assert.deepEqual(elevenLabs.loeschungen(gespraechId), [200]);
  });

  const UNBEKANNT = { status: ERROR_ENVELOPES.notFound.httpStatus, koerper: ERROR_ENVELOPES.notFound.body };
  const FALSCHER_SCHLUESSEL = { status: ERROR_ENVELOPES.unauthorizedBadKey.httpStatus, koerper: ERROR_ENVELOPES.unauthorizedBadKey.body };
  const STOERUNG = { status: HTTP_SERVER_ERROR, koerper: {} };
  const FERTIG = { status: HTTP_OK, koerper: CONVERSATION_DONE_WITH_ANALYSIS };

  for (const { fall, id, antworten, verlauf, grund, unklareAnnahme } of [
    { fall: "Antwortet ElevenLabs dreimal in Folge mit 404, endet der Anruf erst nach der dritten Abfrage", id: "call_abfrage_404", antworten: [UNBEKANNT, UNBEKANNT, UNBEKANNT], verlauf: ["active", "active", "failed"], grund: "result-unknown:poll-provider-404", unklareAnnahme: "poll_permanent_provider_error" },
    { fall: "Antwortet ElevenLabs dreimal in Folge mit 401, endet der Anruf erst nach der dritten Abfrage", id: "call_abfrage_401", antworten: [FALSCHER_SCHLUESSEL, FALSCHER_SCHLUESSEL, FALSCHER_SCHLUESSEL], verlauf: ["active", "active", "failed"], grund: "result-unknown:poll-provider-401", unklareAnnahme: "poll_permanent_provider_error" },
    { fall: "Unterbricht ein 500 eine Reihe von 404, beginnt die Zaehlung neu, und der Anruf endet erst nach drei weiteren 404", id: "call_abfrage_unterbrochen", antworten: [UNBEKANNT, UNBEKANNT, STOERUNG, UNBEKANNT, UNBEKANNT, UNBEKANNT], verlauf: ["active", "active", "active", "active", "active", "failed"], grund: "result-unknown:poll-provider-404", unklareAnnahme: "poll_permanent_provider_error" },
    { fall: "Antwortet ElevenLabs dreimal mit 500 und danach mit dem fertigen Gespraech, endet der Anruf regulaer", id: "call_abfrage_erholt", antworten: [STOERUNG, STOERUNG, STOERUNG, FERTIG], verlauf: ["active", "active", "active", "completed"], grund: null, unklareAnnahme: null },
  ])
    test(`Ergebnisabfrage: ${fall}`, async () => {
      const { gespraechId } = await laufendesGespraech(id);
      await setzeFrist(srv.sql, { callId: id, art: "abfrage", um: isoVor(0, testUhrMs) });
      const gesehen = [];
      for (const antwort of antworten) {
        elevenLabs.antworte(gespraechId, antwort);
        await srv.hintergrund.starte("fristen");
        await srv.hintergrund.abwarten();
        gesehen.push((await gespeichert(id)).status);
        testUhrMs += ABFRAGE_ABSTAND_MS;
        await uhrVorstellen(srv, ABFRAGE_ABSTAND_MS);
      }
      assert.deepEqual(gesehen, verlauf);
      const { grund: gespeicherterGrund, buchungen } = await gespeichert(id);
      assert.deepEqual({ grund: gespeicherterGrund, buchungen }, { grund, buchungen: 1 });
      assert.equal(await grundDerUnklarenAnnahme(id), unklareAnnahme);
    });
});

for (const fehlend of ["beendeAnruf", "ergebnisSchreiben"]) {
  test(`Der Anrufstart lässt sich ohne ${fehlend} nicht aufbauen und nennt die fehlende Funktion, statt erst am Ende eines Anrufs zu scheitern`, () => {
    const abschluss = { beendeAnruf, ergebnisSchreiben: async () => {}, [fehlend]: undefined };
    assert.throws(() => makeElevenLabsOutbound({ store: {}, config: elConfig(), ...abschluss }), new RegExp(`\\b${fehlend}\\b`));
  });
}
