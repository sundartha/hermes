import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { beendeAnruf, billThunk, elevenLabsHangUpAction, erzeugeTexte, hangUpAction, makeCallLifecycle } from "../../src/anrufe/eingang.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { neueAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";
import { makeCallRoutes } from "../../src/anrufe/routen/api-calls.ts";
import { cappedEndedAtMs, classifyCallTime } from "../../src/store/state-ops.js";
import { VOICE_ENGINE } from "../../src/config.ts";
import { ELEVENLABS_HOECHSTDAUER_S } from "../../src/begriffe/anrufe.ts";
import { MS_PER_SECOND } from "../../src/utils/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { withFetch } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { CONVERSATION_DONE_WITH_ANALYSIS, ERROR_ENVELOPES } from "../fixtures/elevenlabs-conversations.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";
import { vorspannDiAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const { makeElevenLabsOutbound } = elevenlabsOutbound();

const ACCOUNT = { apiKey: "test-key", apiBase: "https://el.test" };
const CONV_ID = "conv_1";
const HTTP_OK = 200;
const HTTP_UNPROCESSABLE = 422;
const HTTP_SERVER_ERROR = 500;
const ONE_HOUR_MS = 3600000;
const ABBRUCH_FRIST_MS = 10_000;
const DAUERHAFTE_FEHLER_BIS_ENDE = 3;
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

test("endActiveCall: Ergebnisabruf (GET) wird ZUERST geholt und persistiert, ERST DANACH geloescht (DELETE)", async () => {
  const call = { id: "call_1", elevenlabsConversationId: CONV_ID, endedAt: "2026-08-15T10:00:00.000Z" };
  const store = spyStore(call);
  const el = makeOutbound(store);
  const methods = [];
  await withFetch(async (_url, init) => {
    methods.push(init.method);
    if (init.method === "GET")
      return {
        ok: true,
        status: HTTP_OK,
        json: async () => ({
          status: "done",
          transcript: [{ role: "agent", message: "Hallo" }],
          metadata: { call_duration_secs: 30 },
          analysis: {},
        }),
      };
    return { ok: true, status: HTTP_OK };
  }, () => el.endActiveCall(call.id));
  assert.deepEqual(methods, ["GET", "DELETE"], "Reihenfolge: Ergebnisabruf VOR dem Loeschversuch");
  assert.deepEqual(
    store.order,
    ["addTranscript", "recordProviderCollectedFields"],
    "Transkript und erhobene Angaben sind PERSISTIERT, bevor der Loeschversuch laeuft; die Dauer von ElevenLabs zieht answeredAt nicht nach",
  );
});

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

async function statusWarnungenBeimLoeschen(kontext, call, loeschAntwort) {
  const el = makeOutbound(spyStore(call));
  const warnungen = kontext.mock.method(console, "warn", () => {});
  await withFetch(async (_url, init) => {
    if (init.method === "GET") throw new Error("provider timeout");
    return loeschAntwort();
  }, () => el.endActiveCall(call.id));
  const zeilen = warnungen.mock.calls.map((aufruf) => String(aufruf.arguments[0]));
  return zeilen.filter((zeile) => zeile.includes("status="));
}

test("endActiveCall: Anbieter lehnt den Loeschversuch ab -> eine Warnung nennt Anruf und Status", async (kontext) => {
  const call = { id: "call_4", elevenlabsConversationId: CONV_ID, endedAt: null };
  const mitStatus = await statusWarnungenBeimLoeschen(kontext, call, () => ({ ok: false, status: HTTP_SERVER_ERROR }));
  assert.equal(mitStatus.length, 1, "genau eine Warnung zum abgelehnten Loeschversuch");
  assert.ok(mitStatus[0].includes(`call=${call.id}`), mitStatus[0]);
  assert.ok(mitStatus[0].includes(`status=${HTTP_SERVER_ERROR}`), mitStatus[0]);
});

test("endActiveCall: Anbieter nimmt den Loeschversuch an -> keine Warnung mit Status", async (kontext) => {
  const call = { id: "call_5", elevenlabsConversationId: CONV_ID, endedAt: null };
  const mitStatus = await statusWarnungenBeimLoeschen(kontext, call, () => ({ ok: true, status: HTTP_OK }));
  assert.deepEqual(mitStatus, []);
});

const GESCHEITERTE_LOESCHVERSUCHE = [
  { fall: "Anbieter lehnt mit 422 ab", loeschAntwort: () => ({ ok: false, status: HTTP_UNPROCESSABLE }), status: HTTP_UNPROCESSABLE },
  {
    fall: "Netzfehler",
    loeschAntwort: () => {
      throw new Error("ECONNRESET");
    },
    status: null,
  },
];

for (const { fall, loeschAntwort, status } of GESCHEITERTE_LOESCHVERSUCHE) {
  test(`endActiveCall: ${fall} beim Loeschversuch -> der Abbruch wirft nicht, eine Warnung nennt status=${status}`, async (kontext) => {
    const call = { id: "call_6", elevenlabsConversationId: CONV_ID, endedAt: null };
    const mitStatus = await statusWarnungenBeimLoeschen(kontext, call, loeschAntwort);
    assert.equal(mitStatus.length, 1, "genau eine Warnung zum gescheiterten Loeschversuch");
    assert.ok(mitStatus[0].includes(`call=${call.id}`), mitStatus[0]);
    assert.ok(mitStatus[0].endsWith(`status=${status}`), mitStatus[0]);
  });
}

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

test("endActiveCall: ohne elevenlabsConversationId -> No-op (kein Netzzugriff)", async () => {
  const store = spyStore({ id: "call_3", elevenlabsConversationId: null });
  const el = makeOutbound(store);
  await withFetch(async () => {
    throw new Error("darf nicht aufgerufen werden");
  }, () => el.endActiveCall("call_3"));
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

test("S1-1: fehlendes metadata.call_duration_secs loggt LAUT auf Fehlerebene (greifbarer Marker, callId, Grund, KEINE Rufnummer)", async () => {
  const call = { id: "call_unclear", elevenlabsConversationId: CONV_ID, endedAt: "2026-08-15T10:00:00.000Z" };
  const store = spyStore(call);
  const el = makeOutbound(store);
  const errorLines = [];
  const originalError = console.error;
  console.error = (...args) => errorLines.push(args.join(" "));
  try {
    await withFetch(
      async (_url, init) => {
        if (init.method === "GET")
          return {
            ok: true,
            status: HTTP_OK,
            json: async () => ({ status: "done", transcript: [], metadata: {}, analysis: {} }),
          };
        return { ok: true, status: HTTP_OK };
      },
      () => el.endActiveCall(call.id),
    );
  } finally {
    console.error = originalError;
  }
  assert.ok(
    errorLines.some(
      (line) =>
        line.includes("Buchungsanker ohne Anbieter-Dauer") &&
        line.includes(call.id) &&
        line.includes("call_duration_secs_unusable"),
    ),
    "der unklare Fall bleibt NICHT still - Fehlerebene-Log mit callId und Grund",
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

test("S1-5: fehlt elevenLabsHangUpAction in der Verdrahtung, wird der Fallback LAUT (Fehlerebene-Log) UND die Antwort bleibt ehrlich", async () => {
  const call = elShapedCall("call_cancel_el_not_wired");
  const store = {
    getCall: (id) => (id === call.id ? call : null),
    beendeAnrufEinmal: async (id, { status }) => {
      call.status = status;
      return call;
    },
  };
  const errorLines = [];
  const originalError = console.error;
  console.error = (...args) => errorLines.push(args.join(" "));
  try {
    const { body } = await postCancel(baseRouteDeps(store), call.id);
    assert.equal(body.hangup_attempted, false, "kein Beende-Weg verdrahtet -> kein Versuch");
    assert.ok(
      errorLines.some((line) => line.includes("nicht verdrahtet")),
      "der Vorgabewert bleibt NICHT still - Fehlerebene-Log beim Gebrauch",
    );
  } finally {
    console.error = originalError;
  }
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

const GESPRAECH_MIT_30_SEKUNDEN = { status: "done", transcript: [], metadata: { call_duration_secs: 30 }, analysis: {} };

for (const { fall, endedAt } of [
  { fall: "ohne endedAt", endedAt: undefined },
  { fall: "mit unlesbarem endedAt", endedAt: "kein-iso-datum" },
]) {
  test(`S2: Abbruch eines Anrufs ${fall}, ElevenLabs meldet 30 s -> wirft nicht, vermerkt call_duration_secs_unusable und loescht trotzdem`, async () => {
    const call = { id: "call_ende_unbrauchbar", elevenlabsConversationId: CONV_ID, endedAt };
    const store = spyStore(call);
    const methoden = [];
    const fehlerzeilen = await fehlerausgabeVonAsync(() =>
      withFetch(async (_url, init) => {
        methoden.push(init.method);
        return { ok: true, status: HTTP_OK, json: async () => GESPRAECH_MIT_30_SEKUNDEN };
      }, () => makeOutbound(store).endActiveCall(call.id)),
    );
    assert.deepEqual(store.unklarGruende, ["call_duration_secs_unusable"]);
    assert.ok(
      fehlerzeilen.some((zeile) => zeile.includes(call.id) && zeile.includes("call_duration_secs_unusable")),
      "der unklare Fall steht mit Anruf und Grund im Fehler-Log",
    );
    assert.deepEqual(methoden, ["GET", "DELETE"]);
  });
}

for (const datei of AGENT_DATEIEN) {
  test(`EL-Hoechstwert ${datei}: die Obergrenze fuer cancel_call ist an die Hoechstdauer des Agenten gebunden`, () => {
    const sollWert = agentKonfig(datei).conversation.max_duration_seconds;
    assert.equal(ELEVENLABS_HOECHSTDAUER_S, sollWert, `cancel_call nennt eine andere Obergrenze als ${datei}`);
  });
}

const WAIT_UNTIL_POLL_INTERVAL_MS = 5;
const ZEITGRENZE_MS = 120_000;

function fristenTaktAttrappe() {
  const takt = { el: null, geplant: false };
  takt.setzeAbfrageFrist = async ({ callId }) => {
    if (takt.geplant) return;
    takt.geplant = true;
    setImmediate(() => {
      takt.geplant = false;
      void takt.el.abfrageDurchLauf(callId);
    });
  };
  return takt;
}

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

const PERMANENT_ERROR_FAELLE = [
  { id: "404 (unbekannte Kennung)", envelope: ERROR_ENVELOPES.notFound },
  { id: "401 (falscher Schluessel)", envelope: ERROR_ENVELOPES.unauthorizedBadKey },
];

for (const fall of PERMANENT_ERROR_FAELLE) {
  test(`F2 (${fall.id}): DAUERHAFTER Fehler stoppt den Poll erst NACH ${DAUERHAFTE_FEHLER_BIS_ENDE} Versuchen IN FOLGE, nicht beim ersten`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const geradeErst = new Date().toISOString();
    const call = {
      id: `call_permanent_${fall.envelope.httpStatus}`,
      status: "active",
      elevenlabsConversationId: CONV_ID,
      answeredAt: geradeErst,
      startedAt: geradeErst,
      endedAt: null,
    };
    const reasons = [];
    const store = {
      ...spyStore(call),
      load: () => ({ calls: [call] }),
      fortschreibeFehlerserie: async ({ permanent }) => {
        call.permanentFehlerSerie = permanent ? (call.permanentFehlerSerie ?? 0) + 1 : 0;
        return call.permanentFehlerSerie;
      },
      setCallEndedAt: (_id, status, endedAtIso) => {
        call.status = status;
        call.endedAt = endedAtIso;
        return call;
      },
      recordAnsweredUnclearReason: (_id, reason) => reasons.push(reason),
    };
    const takt = fristenTaktAttrappe();
    store.setzeAbfrageFrist = takt.setzeAbfrageFrist;
    let billed = false;
    const abrechnung = new EventEmitter();
    let pollAttempts = 0;
    takt.el = makeElevenLabsOutbound({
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
      async () => {
        if (call.status === "active") pollAttempts += 1;
        return { ok: false, status: fall.envelope.httpStatus, json: async () => fall.envelope.body };
      },
      async () => {
        await takt.el.abfrageDurchLauf(call.id);
        await warteBis(t, { quellen: [abrechnung] }, () => billed);
      },
    );
    assert.equal(call.status, "failed", "DAUERHAFT stoppt den Poll, statt endlos weiterzupollen");
    assert.equal(
      pollAttempts,
      DAUERHAFTE_FEHLER_BIS_ENDE,
      `${pollAttempts} statt ${DAUERHAFTE_FEHLER_BIS_ENDE} Poll-Versuche - VOR der Schwelle muss ` +
        "weiterversucht werden (ein einzelner Fehler darf nicht sofort aufgeben) UND NACH der Schwelle " +
        "ist Schluss (kein weiterer Poll-Versuch mehr)",
    );
    assert.deepEqual(
      reasons,
      ["poll_permanent_provider_error"],
      "der Grund wird festgehalten (recordAnsweredUnclearReason), nicht nur der Status geaendert",
    );
  });
}

test("F3: ein ungemessener Fehlerstatus (500) bleibt VORUEBERGEHEND - der Poll haelt durch, bis das echte Ergebnis da ist", { timeout: ZEITGRENZE_MS }, async (t) => {
  const geradeErst = new Date().toISOString();
  const call = {
    id: "call_transient_recovery",
    status: "active",
    elevenlabsConversationId: CONV_ID,
    answeredAt: geradeErst,
    startedAt: geradeErst,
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
    endCallRecord: (_id, status) => {
      call.status = status;
      call.endedAt = new Date().toISOString();
      return call;
    },
  };
  const takt = fristenTaktAttrappe();
  store.setzeAbfrageFrist = takt.setzeAbfrageFrist;
  let billed = false;
  const abrechnung = new EventEmitter();
  let getAttempts = 0;
  const TRANSIENT_FAILURES_BEFORE_SUCCESS = 2;
  takt.el = makeElevenLabsOutbound({
    texte: erzeugeTexte(),
    store,
    config: withConfigNamespaces({
      elevenLabsOutbound: { ...ACCOUNT, resultPollMs: WAIT_UNTIL_POLL_INTERVAL_MS },
    }),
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
    async (_url, init) => {
      if (init.method !== "GET") return { ok: true, status: HTTP_OK };
      getAttempts += 1;
      if (getAttempts <= TRANSIENT_FAILURES_BEFORE_SUCCESS) return { ok: false, status: HTTP_SERVER_ERROR };
      return { ok: true, status: HTTP_OK, json: async () => CONVERSATION_DONE_WITH_ANALYSIS };
    },
    async () => {
      await takt.el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [abrechnung] }, () => billed);
    },
  );
  assert.ok(
    getAttempts > TRANSIENT_FAILURES_BEFORE_SUCCESS,
    "der Poll muss ueber die 500er hinweg erneut versuchen",
  );
  assert.equal(call.status, "completed", "das ECHTE Ergebnis kommt an, sobald der Anbieter antwortet");
});

for (const fehlend of ["beendeAnruf", "ergebnisSchreiben"]) {
  test(`Der Anrufstart lässt sich ohne ${fehlend} nicht aufbauen und nennt die fehlende Funktion, statt erst am Ende eines Anrufs zu scheitern`, () => {
    const abschluss = { beendeAnruf, ergebnisSchreiben: async () => {}, [fehlend]: undefined };
    assert.throws(() => makeElevenLabsOutbound({ store: {}, config: elConfig(), ...abschluss }), new RegExp(`\\b${fehlend}\\b`));
  });
}
