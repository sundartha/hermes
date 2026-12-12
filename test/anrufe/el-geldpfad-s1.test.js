import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";

import { voiceMinutesOf } from "../../src/billing/metering.ts";
import { REQUEST_TIMEOUT_MS } from "../../src/elevenlabs/convai.ts";
import {
  EL_ABORT_PROVIDER_TIMEOUT_MS,
  ELEVENLABS_PROVIDER_MAX_DURATION_S,
  makeElevenLabsOutbound,
} from "../../src/elevenlabs/outbound.js";
import * as ops from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { MAX_CALL_DURATION_CAP_S } from "../../src/begriffe/anrufe.ts";
import { publicCall } from "../../src/store/views.ts";
import { billThunk, elevenLabsHangUpAction, terminateAndBillCall } from "../../src/telephony/call-termination.ts";
import { MS_PER_SECOND } from "../../src/utils/timer.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { CONVERSATION_IN_PROGRESS } from "../fixtures/elevenlabs-conversations.js";
import { storeOpsFacade, withFetch } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";

const ACCOUNT = { apiKey: "test-key", apiBase: "https://el.test" };
const CONV_ID = "conv_geldpfad";
const HTTP_OK = 200;
const HTTP_SERVER_ERROR = 500;
const SECONDS_PER_MINUTE = 60;
const ZEITGRENZE_MS = 120_000;

const elConfig = () => withConfigNamespaces({ elevenLabsOutbound: ACCOUNT });

function seedActiveCall({ maxDurationS, laufzeitSekunden }) {
  const state = ops.makeDefaultState();
  const call = ops.createCall(state, {
    direction: "outbound",
    from: "+491700000000",
    to: "+491701111111",
    goal: "Termin vereinbaren",
    tenantId: BOOTSTRAP_TENANT_ID,
    maxDurationS,
  });
  const anker = new Date(Date.now() - laufzeitSekunden * MS_PER_SECOND).toISOString();
  call.elevenlabsConversationId = CONV_ID;
  call.startedAt = anker;
  call.answeredAt = anker;
  return { state, call };
}

function makeOutbound(store, extra) {
  return makeElevenLabsOutbound({
    store,
    config: elConfig(),
    terminateAndBillCall,
    billThunk,
    finishCall: () => {},
    ...extra,
  });
}

const ZOMBIE_UEBERZUG_S = 600;
const ANBIETER_MINUTEN = ELEVENLABS_PROVIDER_MAX_DURATION_S / SECONDS_PER_MINUTE;
const PLATTFORM_MINUTEN = MAX_CALL_DURATION_CAP_S / SECONDS_PER_MINUTE;

test("S1-A: eigene 1800-s-Frist + dauerhaft stummer Ergebnisabruf -> gebucht werden die ANBIETER-Minuten, nicht die Plattform-Minuten", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { state, call } = seedActiveCall({
    maxDurationS: MAX_CALL_DURATION_CAP_S,
    laufzeitSekunden: MAX_CALL_DURATION_CAP_S + ZOMBIE_UEBERZUG_S,
  });
  const store = storeOpsFacade(state);
  let billed = false;
  const abrechnung = new EventEmitter();
  const el = makeOutbound(store, {
    billThunk: () => () => {
      billed = true;
      abrechnung.emit("aenderung");
    },
  });

  await withFetch(
    async () => ({ ok: false, status: HTTP_SERVER_ERROR }),
    async () => {
      await el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [abrechnung] }, () => billed);
    },
  );

  const gebuchteSekunden = (Date.parse(call.endedAt) - Date.parse(call.answeredAt)) / MS_PER_SECOND;
  assert.equal(
    gebuchteSekunden,
    ELEVENLABS_PROVIDER_MAX_DURATION_S,
    "der gekappte Ende-Anker muss am ANBIETER-Deckel haengen, nicht an der anrufeigenen Frist",
  );
  assert.equal(
    voiceMinutesOf(call),
    ANBIETER_MINUTEN,
    `gebucht gehoeren ${ANBIETER_MINUTEN} Minuten (Anbieter-Deckel)`,
  );
  assert.notEqual(
    voiceMinutesOf(call),
    PLATTFORM_MINUTEN,
    `${PLATTFORM_MINUTEN} statt ${ANBIETER_MINUTEN} Minuten ist der Defekt: das Dreifache, bei 30 ct/min 9,00 statt 3,00 EUR je Anruf`,
  );
});

test("S1-A: eine KUERZERE anrufeigene Frist bleibt wirksam - die Kappung ist das Minimum, kein Festwert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const KURZE_FRIST_S = 120;
  const { state, call } = seedActiveCall({
    maxDurationS: KURZE_FRIST_S,
    laufzeitSekunden: MAX_CALL_DURATION_CAP_S,
  });
  const store = storeOpsFacade(state);
  let billed = false;
  const abrechnung = new EventEmitter();
  const el = makeOutbound(store, {
    billThunk: () => () => {
      billed = true;
      abrechnung.emit("aenderung");
    },
  });

  await withFetch(
    async () => ({ ok: false, status: HTTP_SERVER_ERROR }),
    async () => {
      await el.abfrageDurchLauf(call.id);
      await warteBis(t, { quellen: [abrechnung] }, () => billed);
    },
  );

  assert.equal(
    (Date.parse(call.endedAt) - Date.parse(call.answeredAt)) / MS_PER_SECOND,
    KURZE_FRIST_S,
    "eine Frist UNTER dem Anbieter-Deckel muss weiterhin gewinnen - sonst waere aus dem Minimum ein Festwert geworden",
  );
});

const GESPRAECHSDAUER_S = 210;
const ERWARTETE_MINUTEN_LAUFEND = Math.ceil(GESPRAECHSDAUER_S / SECONDS_PER_MINUTE);
const GRUND_LAUFEND = "call_duration_secs_unknown_conversation_in_progress";
const GRUND_NICHT_ABGENOMMEN = "call_duration_secs_zero_not_answered";

test("S1-B: Abbruch auf ein LAUFENDES Gespraech (in-progress, Dauer 0) loescht den Buchungsanker NICHT - vier Minuten bleiben vier Minuten", async () => {
  const { state, call } = seedActiveCall({
    maxDurationS: MAX_CALL_DURATION_CAP_S,
    laufzeitSekunden: GESPRAECHSDAUER_S,
  });
  const store = storeOpsFacade(state);
  const el = makeOutbound(store);
  const angenommenVorAbbruch = call.answeredAt;

  const fehlerzeilen = await fehlerausgabeVonAsync(() =>
    withFetch(
      async (_url, init) =>
        init.method === "GET"
          ? { ok: true, status: HTTP_OK, json: async () => CONVERSATION_IN_PROGRESS }
          : { ok: true, status: HTTP_OK },
      () =>
        terminateAndBillCall({
          persistEnd: () => store.endCallRecord(call.id, "cancelled"),
          hangUp: elevenLabsHangUpAction(el.endActiveCall, call),
          bill: () => {},
          callId: call.id,
        }),
    ),
  );

  assert.equal(
    call.answeredAt,
    angenommenVorAbbruch,
    "der Buchungsanker eines LAUFENDEN Gespraechs darf nicht geloescht werden - der Anbieter kennt die Dauer nur noch nicht",
  );
  assert.equal(
    voiceMinutesOf(call),
    ERWARTETE_MINUTEN_LAUFEND,
    `gebucht gehoeren die tatsaechlich gesprochenen ${ERWARTETE_MINUTEN_LAUFEND} Minuten - 0 waere der Defekt (wir zahlen Anbieter und Carrier voll)`,
  );
  assert.equal(
    call.answeredUnclearReason,
    GRUND_LAUFEND,
    "der Fall traegt einen EIGENEN Grund - 'laufend' und 'nie abgenommen' duerfen nicht auf dasselbe Label fallen",
  );
  assert.ok(
    fehlerzeilen.some(
      (zeile) =>
        zeile.includes("Buchungsanker ohne Anbieter-Dauer") &&
        zeile.includes(call.id) &&
        zeile.includes(GRUND_LAUFEND),
    ),
    `kein lautes Log fuer den nicht aus der Anbieter-Dauer gebildeten Anker: ${fehlerzeilen.join(" | ")}`,
  );
  assert.ok(
    fehlerzeilen.every((zeile) => !zeile.includes(call.to)),
    "das Log darf die Rufnummer nicht tragen (Absolute Regel 4/5)",
  );
});

test("S1-B: ein BEENDETES Gespraech mit Dauer 0 bleibt 'niemand hat abgenommen' - eigener Grund, eigenes Log, kein Anker", async () => {
  const { state, call } = seedActiveCall({
    maxDurationS: MAX_CALL_DURATION_CAP_S,
    laufzeitSekunden: GESPRAECHSDAUER_S,
  });
  const store = storeOpsFacade(state);
  const el = makeOutbound(store);

  const fehlerzeilen = await fehlerausgabeVonAsync(() =>
    withFetch(
      async (_url, init) =>
        init.method === "GET"
          ? {
              ok: true,
              status: HTTP_OK,
              json: async () => ({ ...CONVERSATION_IN_PROGRESS, status: "done" }),
            }
          : { ok: true, status: HTTP_OK },
      () =>
        terminateAndBillCall({
          persistEnd: () => store.endCallRecord(call.id, "cancelled"),
          hangUp: elevenLabsHangUpAction(el.endActiveCall, call),
          bill: () => {},
          callId: call.id,
        }),
    ),
  );

  assert.equal(call.answeredAt, null, "ein beendetes Gespraech mit Dauer 0 hat niemand angenommen - der Anker faellt");
  assert.equal(voiceMinutesOf(call), 0, "ohne Rufannahme wird nichts gebucht (unveraenderte Eigentuemer-Auflage)");
  assert.equal(call.answeredUnclearReason, GRUND_NICHT_ABGENOMMEN, "auch der bekannte Fall traegt jetzt seinen Grund");
  assert.ok(
    fehlerzeilen.some((zeile) => zeile.includes(GRUND_NICHT_ABGENOMMEN) && zeile.includes(call.id)),
    `der 0-Sekunden-Fall war der EINZIGE, der bisher gar nichts meldete: ${fehlerzeilen.join(" | ")}`,
  );
});

test("S1-B: der Grund verlaesst den Server ueber den Anruf-Datensatz (publicCall/GET /api/calls/{id}) - ohne Kostenfelder", () => {
  const { state, call } = seedActiveCall({
    maxDurationS: MAX_CALL_DURATION_CAP_S,
    laufzeitSekunden: GESPRAECHSDAUER_S,
  });
  ops.recordAnsweredUnclearReason(state, call.id, GRUND_LAUFEND);
  const sichtbar = publicCall(call);

  assert.equal(
    sichtbar.answeredUnclearReason,
    GRUND_LAUFEND,
    "der Grund muss nach aussen sichtbar sein - sonst ist er nur ein Eintrag, den niemand je liest",
  );
  for (const geldfeld of ["estimatedCostCents", "actualCostMicroCents", "costTruedAt", "costTruingAttempts"]) {
    assert.ok(
      !(geldfeld in sichtbar),
      `${geldfeld} gehoert NICHT nach aussen - die Sichtbarkeit des Grundes darf keine Kostenwerte mitnehmen`,
    );
  }
});

const ZEITRAFFER = 100;
const RUECKKEHR_SCHWELLE_MS = 600;

async function withZeitrafferAbortSignal(run) {
  const original = AbortSignal.timeout;
  const angefordert = [];
  AbortSignal.timeout = (ms) => {
    angefordert.push(ms);
    return original.call(AbortSignal, ms / ZEITRAFFER);
  };
  try {
    await run();
  } finally {
    AbortSignal.timeout = original;
  }
  return angefordert;
}

const LEITUNG_OFFEN_TAKT_MS = 1000;
const stummerAnbieter = (_url, init) =>
  new Promise((_resolve, reject) => {
    const offeneLeitung = setInterval(() => {}, LEITUNG_OFFEN_TAKT_MS);
    init.signal.addEventListener("abort", () => {
      clearInterval(offeneLeitung);
      reject(new Error("The operation was aborted due to timeout"));
    });
  });

test("S1-C: ein stummer Anbieter laesst den Abbruch nach der KURZEN Frist zurueckkommen, nicht nach 120 s", async () => {
  const { state, call } = seedActiveCall({
    maxDurationS: MAX_CALL_DURATION_CAP_S,
    laufzeitSekunden: GESPRAECHSDAUER_S,
  });
  const el = makeOutbound(storeOpsFacade(state));
  const start = Date.now();

  const angeforderteFristen = await withZeitrafferAbortSignal(() =>
    withFetch(stummerAnbieter, () => el.endActiveCall(call.id)),
  );
  const gemesseneRueckkehrMs = Date.now() - start;

  assert.deepEqual(
    angeforderteFristen,
    [EL_ABORT_PROVIDER_TIMEOUT_MS, EL_ABORT_PROVIDER_TIMEOUT_MS],
    "BEIDE Anbieter-Aufrufe des Abbruch-Pfades (Ergebnisabruf GET, Loeschversuch DELETE) muessen die kurze Frist anfordern",
  );
  assert.ok(
    gemesseneRueckkehrMs < RUECKKEHR_SCHWELLE_MS,
    `der Abbruch kam erst nach ${gemesseneRueckkehrMs} ms zurueck (Zeitraffer 1:${ZEITRAFFER}) - mit der 120-s-Bestandsfrist am DELETE waeren es ueber ${REQUEST_TIMEOUT_MS / ZEITRAFFER} ms`,
  );
});
