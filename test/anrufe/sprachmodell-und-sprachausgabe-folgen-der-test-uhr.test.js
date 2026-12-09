import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { TELNYX_TEST_OWNER_NUMBER, TELNYX_TEST_SIGNATURE_HEADERS, postTelnyxIncoming, seedState, seedWithTelnyxNumber, warteAufEreignis } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { playTtsEnv } from "../gemeinsam/play-tts-server.mjs";
import { FAKE_FIRST_CHUNK, FAKE_REST_CHUNK } from "../helpers/fake-tts-stream.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { config } from "../../src/config.ts";
import { createLlmClient } from "../../src/llm.js";
import { createLlmProvider } from "../../src/llm/registry.ts";
import { LLM_PROVIDER } from "../../src/llm/provider.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makeConfigOverrides } from "../helpers.js";
import { DEEPSEEK_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_OK = 200;
const KIND_FRIST = { timeout: 120_000 };
const LOGZEILE_HOECHSTENS_MS = 20_000;

const ANTWORTZEIT_DES_MODELLS_MS = 4321;
const ERSTES_AUDIO_NACH_MS = 1234;
const GESAMTFRIST_SPRACHAUSGABE_MS = 10_000;

function warteAufLogzeile(srv, muster) {
  return warteAufEreignis([srv.ereignisse], () => muster.test(srv.stdout), { timeoutMs: LOGZEILE_HOECHSTENS_MS }).then(
    () => srv.stdout.split("\n").find((zeile) => muster.test(zeile)),
  );
}

function starteHaltendeAttrappe() {
  const angekommen = new EventEmitter();
  const anfragen = [];
  const server = http.createServer((req, res) => {
    const teile = [];
    req.on("data", (teil) => teile.push(teil));
    req.on("end", () => {
      const anfrage = { url: req.url, body: Buffer.concat(teile).toString("utf8"), res };
      anfragen.push(anfrage);
      angekommen.emit("anfrage", anfrage);
    });
  });
  return new Promise((bereit) =>
    server.listen(0, "127.0.0.1", () =>
      bereit({
        url: `http://127.0.0.1:${server.address().port}`,
        naechste: () =>
          anfragen.length > 0
            ? Promise.resolve(anfragen.shift())
            : once(angekommen, "anfrage", { signal: AbortSignal.timeout(LOGZEILE_HOECHSTENS_MS) }).then(([anfrage]) => {
                anfragen.splice(anfragen.indexOf(anfrage), 1);
                return anfrage;
              }),
        close: async () => {
          server.closeAllConnections();
          await new Promise((fertig) => server.close(fertig));
        },
      }),
    ),
  );
}

function antworteAlsModell(res) {
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      id: "msg_test_uhr",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5",
      content: [{ type: "tool_use", id: "tu_test_uhr", name: "eroeffnungszeile", input: { reason: "Ich rufe an, um einen Termin zu vereinbaren." } }],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 60, output_tokens: 25 },
    }),
  );
}

const ANRUF_ENV = {
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_OPENING_LINE_LLM_ENABLED: "true",
  METRICS_ENABLED: "true",
};

test("sprachmodell-folgt-der-test-uhr: antwortet das Sprachmodell, waehrend die angehaltene Test-Uhr um 4321 ms vorgestellt wird, meldet Hermes genau diese Dauer", KIND_FRIST, async (t) => {
  const modell = await starteHaltendeAttrappe();
  t.after(() => modell.close());
  const srv = await starteHermesAufPglite({
    env: { ...ANRUF_ENV, ANTHROPIC_BASE_URL: modell.url },
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
      profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } },
    }),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  try {
    await uhrAnhalten(srv);
    const anruf = abrufMitFrist(
      `${srv.localUrl}/api/calls`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: "+4915112349001", objective: "Zahnreinigung" }) },
      { wartezeitMs: LOGZEILE_HOECHSTENS_MS },
    );
    const anfrage = await modell.naechste();
    await uhrVorstellen(srv, ANTWORTZEIT_DES_MODELLS_MS);
    antworteAlsModell(anfrage.res);
    await anruf;
    const zeile = await warteAufLogzeile(srv, /\[metrics\] llm \{.*"outcome":"success"/);
    const metrik = JSON.parse(zeile.slice(zeile.indexOf("{")));
    assert.equal(
      metrik.latencyMs,
      ANTWORTZEIT_DES_MODELLS_MS,
      "die gemeldete Dauer des Sprachmodells kommt aus der Zeitquelle: bei angehaltener Uhr ist sie genau die Zeit, " +
        "um die der Test die Uhr waehrend der Antwort vorgestellt hat",
    );
    assert.equal(metrik.attempts, 1);
  } finally {
    await srv.stop();
  }
});

async function letzterAnruf(srv) {
  const { calls } = await srv.leseSpeicher();
  return calls.at(-1).id;
}

async function rueckfall(srv) {
  const res = await postTelnyxIncoming(srv, { callSid: "CAtestuhrtts" });
  assert.equal(res.status, HTTP_OK);
  await res.text();
  const callId = await letzterAnruf(srv);
  return abrufMitFrist(
    `${srv.localUrl}/voice/el-rueckfall?callId=${callId}&quelle=dial_ende`,
    { method: "POST", headers: TELNYX_TEST_SIGNATURE_HEADERS, body: new URLSearchParams({ CallSid: `rueckfall-${callId}` }) },
    { wartezeitMs: LOGZEILE_HOECHSTENS_MS },
  );
}

async function mitSprachausgabe(env, lauf) {
  const anbieter = await starteHaltendeAttrappe();
  try {
    const srv = await starteHermesAufPglite({ seed: seedWithTelnyxNumber(), env: { ...playTtsEnv(anbieter.url), ...env } });
    try {
      await lauf(srv, anbieter);
    } finally {
      await srv.stop();
    }
  } finally {
    await anbieter.close();
  }
}

async function erstesAudioNach(srv, anbieter, { vorstellenMs, mitRest }) {
  await uhrAnhalten(srv);
  const antwort = rueckfall(srv);
  const anfrage = await anbieter.naechste();
  await uhrVorstellen(srv, vorstellenMs);
  anfrage.res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
  anfrage.res.write(Buffer.from(FAKE_FIRST_CHUNK));
  if (mitRest) anfrage.res.end(Buffer.from(FAKE_REST_CHUNK));
  const texml = await (await antwort).text();
  return { texml, zeile: await warteAufLogzeile(srv, SYNTHESEZEILE) };
}

const SYNTHESEZEILE = /\[play-tts\] Synthese (vollstaendig|abgebrochen) \(/;
const MIT_GESAMTFRIST = { ELEVENLABS_SYNTH_TOTAL_TIMEOUT_MS: String(GESAMTFRIST_SPRACHAUSGABE_MS) };

test("sprachausgabe-folgt-der-test-uhr: kommt das erste Audio 1234 ms spaet auf der Test-Uhr, meldet Hermes 1234 ms und laesst den Rest innerhalb der verbleibenden Frist fertig laufen", KIND_FRIST, async () => {
  await mitSprachausgabe(MIT_GESAMTFRIST, async (srv, anbieter) => {
    const { texml, zeile } = await erstesAudioNach(srv, anbieter, { vorstellenMs: ERSTES_AUDIO_NACH_MS, mitRest: true });
    assert.match(
      zeile,
      new RegExp(`Synthese vollstaendig \\(erstes Audio ${ERSTES_AUDIO_NACH_MS} ms, Gesamt ${ERSTES_AUDIO_NACH_MS} ms\\)`),
      "erstes Audio und Gesamtdauer kommen aus der Zeitquelle, und die verbleibende Frist laesst den Rest fertig laufen",
    );
    assert.match(texml, /<Play>/, "der vollstaendige Satz wird als Audio abgespielt");
  });
});

test("sprachausgabe-folgt-der-test-uhr: ist die Gesamtfrist auf der Test-Uhr schon beim ersten Audio verbraucht, bricht Hermes den Rest sofort ab, statt die Frist neu beginnen zu lassen", KIND_FRIST, async () => {
  await mitSprachausgabe(MIT_GESAMTFRIST, async (srv, anbieter) => {
    const { texml, zeile } = await erstesAudioNach(srv, anbieter, { vorstellenMs: GESAMTFRIST_SPRACHAUSGABE_MS, mitRest: false });
    assert.match(
      zeile,
      new RegExp(`Synthese abgebrochen \\(erstes Audio ${GESAMTFRIST_SPRACHAUSGABE_MS} ms, Gesamt ${GESAMTFRIST_SPRACHAUSGABE_MS} ms\\)`),
      "die Gesamtfrist fuer den Rest wird um die auf der Test-Uhr verstrichene Zeit kuerzer: " +
        `nach ${GESAMTFRIST_SPRACHAUSGABE_MS} ms auf der Test-Uhr bleibt nichts uebrig, und Hermes bricht den Rest ab`,
    );
    assert.doesNotMatch(texml, /<Play>/, "ein abgebrochener Satz vor dem Auflegen wird nicht abgespielt");
  });
});

const HTTP_BAD_REQUEST = 400;
const HTTP_SERVICE_UNAVAILABLE = 503;
const UHR_BEIM_BEGINN_MS = 1_700_000_000_000;
const BIS_ZUM_FEHLER_VERSTRICHEN_MS = 2345;
const WARTEZEIT_GRUNDWERT_MS = 4000;
const ZUFALL_FEST = 0.5;
const WARTEZEIT_NACH_ERSTEM_FEHLER_MS = Math.floor(ZUFALL_FEST * WARTEZEIT_GRUNDWERT_MS);
const DEEPSEEK_FRIST_MS = 60_000;

function modellKonfig(ueberschreibungen) {
  return withConfigNamespaces({
    llmRequestTimeoutMs: 3500,
    llmMaxRetries: 0,
    llmBackoffMs: WARTEZEIT_GRUNDWERT_MS,
    llmBreakerThreshold: 5,
    llmBreakerWindowMs: 10_000,
    llmBreakerCooldownMs: 30_000,
    ...ueberschreibungen,
  });
}

function modellAntwortOk() {
  return { content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } };
}

test("sprachmodell-folgt-der-uhr: scheitert das Sprachmodell, nachdem die Uhr um 2345 ms weitergelaufen ist, meldet Hermes beim Fehler genau diese Dauer", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: UHR_BEIM_BEGINN_MS });
  const kennzahlen = [];
  const client = createLlmClient({
    config: modellKonfig(),
    metrics: { llmCall: (kennzahl) => kennzahlen.push(kennzahl) },
    messagesCreate: async () => {
      t.mock.timers.tick(BIS_ZUM_FEHLER_VERSTRICHEN_MS);
      throw { status: HTTP_BAD_REQUEST, message: `HTTP ${HTTP_BAD_REQUEST}` };
    },
  });
  await assert.rejects(client.complete({}), { status: HTTP_BAD_REQUEST });
  assert.equal(kennzahlen.length, 1);
  assert.equal(kennzahlen[0].outcome, "non-transient");
  assert.equal(
    kennzahlen[0].latencyMs,
    BIS_ZUM_FEHLER_VERSTRICHEN_MS,
    "auch im Fehlerfall ist die gemeldete Dauer die Zeit zwischen Beginn und Fehler auf der Uhr der Zeitquelle",
  );
});

test("sprachmodell-wartet-nach-voruebergehendem-fehler: Hermes stellt genau einen Wecker mit der Wartezeit 2000 ms, bevor es das Sprachmodell erneut fragt", async (t) => {
  t.mock.method(Math, "random", () => ZUFALL_FEST);
  const gestellteWartezeiten = [];
  t.mock.method(globalThis, "setTimeout", (rueckruf, ms, ...weitere) => {
    gestellteWartezeiten.push(ms);
    return setImmediate(rueckruf, ...weitere);
  });
  let anbieterAufrufe = 0;
  const client = createLlmClient({
    config: modellKonfig({ llmMaxRetries: 1 }),
    messagesCreate: async () => {
      anbieterAufrufe += 1;
      if (anbieterAufrufe === 1) throw { status: HTTP_SERVICE_UNAVAILABLE, message: `HTTP ${HTTP_SERVICE_UNAVAILABLE}` };
      return modellAntwortOk();
    },
  });
  await client.complete({});
  assert.equal(anbieterAufrufe, 2, "nach einem voruebergehenden Fehler fragt Hermes das Sprachmodell genau einmal erneut");
  assert.deepEqual(
    gestellteWartezeiten.filter((ms) => ms === WARTEZEIT_NACH_ERSTEM_FEHLER_MS),
    [WARTEZEIT_NACH_ERSTEM_FEHLER_MS],
    "vor dem erneuten Versuch wartet Hermes ueber einen Wecker der Zeitquelle genau die Wartezeit aus Grundwert und Zufall",
  );
});

const { withConfigOverrides } = makeConfigOverrides(config);
const DEEPSEEK_ANTWORT = {
  ok: true,
  status: HTTP_OK,
  json: async () => ({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
  text: async () => "",
};

async function deepseekSignalBei(requestTimeoutMs) {
  const signale = [];
  await withConfigOverrides({ llmProvider: LLM_PROVIDER.DEEPSEEK, deepseekApiKey: DEEPSEEK_SCHLUESSEL_BEISPIEL }, async () => {
    const provider = createLlmProvider({
      requestTimeoutMs,
      chatCompletionsFetch: (_url, init) => {
        signale.push(init.signal);
        return Promise.resolve(DEEPSEEK_ANTWORT);
      },
    });
    const zug = await provider.complete({ model: "deepseek-v4-pro", messages: [{ role: "user", content: "x" }] });
    assert.equal(zug.text, "ok");
  });
  return signale[0];
}

for (const frist of [undefined, 0]) {
  test(`deepseek-frist-aus-der-zeitquelle: Frist ${String(frist)} stellt keine Frist und der Aufruf gelingt`, async () => {
    assert.equal(await deepseekSignalBei(frist), undefined, "ohne positive Frist geht kein Fristsignal an den Anbieter");
  });
}

test("deepseek-frist-aus-der-zeitquelle: eine positive Frist geht als noch nicht abgelaufenes Fristsignal an den Anbieter", async () => {
  const signal = await deepseekSignalBei(DEEPSEEK_FRIST_MS);
  assert.ok(signal instanceof AbortSignal, "eine positive Frist kommt als Fristsignal aus der Zeitquelle beim Anbieter an");
  assert.equal(signal.aborted, false);
});
