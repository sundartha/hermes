import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import Anthropic from "@anthropic-ai/sdk";
import {
  activeLlmErrors,
  attemptReachedProvider,
  createLlmClient,
  LlmUnavailableError,
} from "../../src/elevenlabs/llm/registry.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

function prematureClose() {
  return { message: "Premature close", code: "ERR_STREAM_PREMATURE_CLOSE" };
}
function apiError(status) {
  return { status, message: `HTTP ${status}` };
}
function connError() {
  return new Anthropic.APIConnectionError({ message: "connection failed" });
}
function okResponse() {
  return {
    content: [{ type: "text", text: "ok" }],
    usage: { input_tokens: 1, output_tokens: 1 },
  };
}

function fakeSleep() {
  const calls = [];
  const fn = (ms) => {
    calls.push(ms);
    return Promise.resolve();
  };
  fn.calls = calls;
  return fn;
}

function llmConfig(overrides = {}) {
  return withConfigNamespaces({
    llmRequestTimeoutMs: 3500,
    llmMaxRetries: 2,
    llmBackoffMs: 1,
    llmBreakerThreshold: 5,
    llmBreakerWindowMs: 10000,
    llmBreakerCooldownMs: 30000,
    ...overrides,
  });
}

const isTransient = (err) => activeLlmErrors().isTransient(err);

test("T-CP2-1: isTransient klassifiziert Premature-close-FetchError als transient", () => {
  assert.equal(isTransient(prematureClose()), true);
});

test("T-CP2-2: isTransient klassifiziert APIConnectionError als transient", () => {
  assert.equal(isTransient(connError()), true);
});

test("T-CP2-3: isTransient klassifiziert HTTP-Status korrekt (transient vs. nicht)", () => {
  for (const s of [408, 409, 429, 500, 502, 503])
    assert.equal(isTransient(apiError(s)), true, `status ${s} sollte transient sein`);
  for (const s of [400, 401, 403, 404, 422])
    assert.equal(isTransient(apiError(s)), false, `status ${s} sollte NICHT transient sein`);
});

test("T-CP2-4: isTransient folgt verschachtelter cause (ECONNRESET) als transient", () => {
  assert.equal(isTransient({ message: "wrapped", cause: { code: "ECONNRESET" } }), true);
  assert.equal(isTransient(null), false);
});

function clientWith({ create, config = llmConfig(), sleep = fakeSleep() } = {}) {
  const metricCalls = [];
  const client = createLlmClient({
    config,
    zweck: "zusammenfassung",
    sleep,
    metrics: { llmCall: (m) => metricCalls.push(m) },
    messagesCreate: create,
  });
  return { client, metricCalls };
}

test("T-CP2-5: ein voruebergehender Modellfehler wird wiederholt, der Aufrufer bekommt die Antwort", async () => {
  const sleep = fakeSleep();
  let calls = 0;
  const { client } = clientWith({
    sleep,
    create: () => {
      calls += 1;
      return calls === 1 ? Promise.reject(prematureClose()) : Promise.resolve(okResponse());
    },
  });
  const turn = await client.complete({});
  assert.equal(turn.text, "ok");
  assert.equal(calls, 2);
  assert.equal(sleep.calls.length, 1);
});

test("Bricht die Verbindung zum Modell mitten in der Antwort ab, wiederholt Hermes die Anfrage und bekommt die Antwort", async () => {
  let angekommen = 0;
  const modell = http.createServer((req, res) => {
    req.resume().on("end", () => {
      angekommen += 1;
      res.writeHead(200, { "content-type": "application/json" });
      if (angekommen > 1) return res.end(JSON.stringify(okResponse()));
      return res.write('{"content":', () => res.destroy());
    });
  });
  await new Promise((bereit) => modell.listen(0, "127.0.0.1", bereit));
  try {
    const sdk = new Anthropic({ apiKey: "x", baseURL: `http://127.0.0.1:${modell.address().port}`, maxRetries: 0 });
    const { client } = clientWith({ create: (params) => sdk.messages.create(params) });
    const turn = await client.complete({ model: "m", max_tokens: 10, messages: [{ role: "user", content: "hi" }] });
    assert.equal(turn.text, "ok");
    assert.equal(angekommen, 2);
  } finally {
    await new Promise((zu) => modell.close(zu));
  }
});

test("T-CP2-6: ein Fehler 400 des Modells wird sofort gemeldet, ohne Pause und ohne Wiederholung", async () => {
  const sleep = fakeSleep();
  let calls = 0;
  const { client } = clientWith({
    sleep,
    create: () => {
      calls += 1;
      return Promise.reject(apiError(400));
    },
  });
  await assert.rejects(
    () => client.complete({}),
    (e) => e.status === 400,
  );
  assert.equal(calls, 1);
  assert.equal(sleep.calls.length, 0);
});

test("T-CP2-7: nach zwei Wiederholungen gilt das Modell als nicht verfuegbar, die Ursache bleibt erhalten", async () => {
  const sleep = fakeSleep();
  let calls = 0;
  const { client } = clientWith({
    sleep,
    config: llmConfig({ llmMaxRetries: 2 }),
    create: () => {
      calls += 1;
      return Promise.reject(prematureClose());
    },
  });
  await assert.rejects(
    () => client.complete({}),
    (e) => e.reason === "retries-exhausted" && e.ursache.message === "Premature close",
  );
  assert.equal(calls, 3);
  assert.equal(sleep.calls.length, 2);
});

test("T-CP2-8: die Pausen vor den Wiederholungen verdoppeln sich und werden mit dem Zufallswert gestreut", async (t) => {
  t.mock.method(Math, "random", () => 0.5);
  const sleep = fakeSleep();
  const { client } = clientWith({
    sleep,
    config: llmConfig({ llmMaxRetries: 2, llmBackoffMs: 100 }),
    create: () => Promise.reject(prematureClose()),
  });
  await assert.rejects(() => client.complete({}));
  assert.deepEqual(sleep.calls, [50, 100]);
});

test("T-CP2-9: Breaker oeffnet nach threshold transienten Fehlern -> Folge-Call wirft circuit-open ohne weiteren SDK-Call", async () => {
  let sdkCalls = 0;
  const config = llmConfig({ llmBreakerThreshold: 2, llmMaxRetries: 0 });
  const { client } = clientWith({
    config,
    create: () => {
      sdkCalls += 1;
      return Promise.reject(prematureClose());
    },
  });
  await assert.rejects(() => client.complete({}), LlmUnavailableError);
  await assert.rejects(() => client.complete({}), LlmUnavailableError);
  const callsAfterSaturation = sdkCalls;
  await assert.rejects(
    () => client.complete({}),
    (e) => e instanceof LlmUnavailableError && e.reason === "circuit-open",
  );
  assert.equal(sdkCalls, callsAfterSaturation);
});

for (const { abstandMs, grund, anfragenBeimModell, folge } of [
  { abstandMs: 9_999, grund: "circuit-open", anfragenBeimModell: 2, folge: "sperren das Modell" },
  { abstandMs: 10_000, grund: "retries-exhausted", anfragenBeimModell: 3, folge: "sperren das Modell nicht" },
]) {
  test(`Zwei Modellfehler im Abstand von ${abstandMs} ms ${folge} (Zeitfenster 10000 ms)`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) });
    let angekommen = 0;
    const { client } = clientWith({
      config: llmConfig({
        llmBreakerThreshold: 2,
        llmBreakerWindowMs: 10_000,
        llmMaxRetries: 0,
      }),
      create: () => {
        angekommen += 1;
        return Promise.reject(prematureClose());
      },
    });
    await assert.rejects(() => client.complete({}), { reason: "retries-exhausted" });
    t.mock.timers.tick(abstandMs);
    await assert.rejects(() => client.complete({}), { reason: "retries-exhausted" });

    await assert.rejects(() => client.complete({}), { reason: grund });
    assert.equal(angekommen, anfragenBeimModell, "Anfragen, die beim Modell ankommen");
  });
}

test("T-CP2-10: Breaker open -> nach Cooldown half-open eine Probe -> Erfolg schliesst ihn", async () => {
  let attempt = 0;
  const config = llmConfig({ llmBreakerThreshold: 1, llmMaxRetries: 0, llmBreakerCooldownMs: 0 });
  const { client } = clientWith({
    config,
    create: () => {
      attempt += 1;
      if (attempt === 1) return Promise.reject(prematureClose());
      return Promise.resolve(okResponse());
    },
  });
  await assert.rejects(() => client.complete({}), LlmUnavailableError);
  const probe = await client.complete({});
  assert.equal(probe.text, "ok");
  const again = await client.complete({});
  assert.equal(again.text, "ok");
});

test("Scheitert die erste Anfrage nach der Abkuehlzeit, ist das Modell sofort wieder gesperrt, auch unter der Fehlerschwelle", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) });
  let angekommen = 0;
  const { client } = clientWith({
    config: llmConfig({
      llmBreakerThreshold: 2,
      llmBreakerWindowMs: 10_000,
      llmBreakerCooldownMs: 30_000,
      llmMaxRetries: 0,
    }),
    create: () => {
      angekommen += 1;
      return Promise.reject(prematureClose());
    },
  });
  await assert.rejects(() => client.complete({}), { reason: "retries-exhausted" });
  await assert.rejects(() => client.complete({}), { reason: "retries-exhausted" });
  t.mock.timers.tick(29_999);
  await assert.rejects(() => client.complete({}), { reason: "circuit-open" });
  assert.equal(angekommen, 2, "vor Ablauf der Abkuehlzeit geht keine Anfrage hinaus");

  t.mock.timers.tick(1);
  await assert.rejects(() => client.complete({}), { reason: "retries-exhausted" });
  await assert.rejects(() => client.complete({}), { reason: "circuit-open" });
  assert.equal(angekommen, 3, "nach der Abkuehlzeit geht genau eine Probe hinaus");
});

test("T-CP2-11: complete mappt erschoepfte transiente Fehler auf LlmUnavailableError(retries-exhausted)", async () => {
  const { client } = clientWith({
    config: llmConfig({ llmMaxRetries: 1, llmBreakerThreshold: 99 }),
    create: () => Promise.reject(prematureClose()),
  });
  await assert.rejects(
    () => client.complete({}),
    (e) => e instanceof LlmUnavailableError && e.reason === "retries-exhausted",
  );
});

test("T-CP2-12: complete propagiert nicht-transienten Fehler (400) unveraendert (kein Wrap)", async () => {
  const { client } = clientWith({
    create: () => Promise.reject(apiError(400)),
  });
  await assert.rejects(
    () => client.complete({}),
    (e) => e.status === 400 && !(e instanceof LlmUnavailableError),
  );
});

test("T-I13-1: complete streift callId vor dem SDK-Call ab (kein unbekanntes Feld im Provider-Request)", async () => {
  let received;
  const { client } = clientWith({
    create: (params) => {
      received = params;
      return Promise.resolve({ id: "x" });
    },
  });
  await client.complete({ callId: "call_42", model: "m", max_tokens: 10 });
  assert.ok(!("callId" in received), "callId darf das SDK nie erreichen");
  assert.equal(received.model, "m");
  assert.equal(received.max_tokens, 10);
});

test("T-I13-2: Metrik traegt bei Erfolg callId + Cache-Zaehler aus resp.usage (additiv)", async () => {
  const { client, metricCalls } = clientWith({
    create: () =>
      Promise.resolve({
        id: "x",
        usage: {
          input_tokens: 5,
          output_tokens: 7,
          cache_creation_input_tokens: 20,
          cache_read_input_tokens: 100,
        },
      }),
  });
  await client.complete({ callId: "call_42" });
  assert.equal(metricCalls.length, 1);
  const m = metricCalls[0];
  assert.equal(m.callId, "call_42");
  assert.equal(m.cache_creation_input_tokens, 20);
  assert.equal(m.cache_read_input_tokens, 100);
  assert.equal(m.outcome, "success");
});

test("T-I13-3: ohne callId/Cache-Felder bleibt die Metrik-Form byte-identisch (nur die vier Basis-Felder)", async () => {
  const { client, metricCalls } = clientWith({ create: () => Promise.resolve({ id: "x" }) });
  await client.complete({});
  assert.deepEqual(Object.keys(metricCalls[0]).sort(), [
    "attempts",
    "breakerState",
    "latencyMs",
    "outcome",
  ]);
});

test("T-I13-4: Fehlerpfad traegt callId, aber KEINE Cache-Zaehler (keine Response vorhanden)", async () => {
  const { client, metricCalls } = clientWith({ create: () => Promise.reject(apiError(401)) });
  await assert.rejects(() => client.complete({ callId: "call_42" }));
  const m = metricCalls[0];
  assert.equal(m.callId, "call_42");
  assert.equal(m.outcome, "non-transient");
  assert.ok(!("cache_creation_input_tokens" in m));
  assert.ok(!("cache_read_input_tokens" in m));
});

test("FIX1-6: die Metrik traegt alle vier Token-Sorten aus resp.usage - >0-Regel unveraendert", async () => {
  const { client, metricCalls } = clientWith({
    create: () =>
      Promise.resolve({
        id: "x",
        usage: {
          input_tokens: 5,
          output_tokens: 7,
          cache_creation_input_tokens: 20,
          cache_read_input_tokens: 100,
        },
      }),
  });
  await client.complete({ callId: "call_42" });
  const m = metricCalls[0];
  assert.equal(m.input_tokens, 5);
  assert.equal(m.output_tokens, 7);
  assert.equal(m.cache_creation_input_tokens, 20);
  assert.equal(m.cache_read_input_tokens, 100);

  const zero = clientWith({
    create: () =>
      Promise.resolve({ id: "y", usage: { input_tokens: 0, output_tokens: 0 } }),
  });
  await zero.client.complete({});
  assert.ok(!("input_tokens" in zero.metricCalls[0]));
  assert.ok(!("output_tokens" in zero.metricCalls[0]));
});

test("S1-10: Breaker-open-Metrik traegt outcome/attempts/breakerState, KEIN latencyMs", async () => {
  const config = llmConfig({ llmBreakerThreshold: 1, llmMaxRetries: 0 });
  const { client, metricCalls } = clientWith({
    config,
    create: () => Promise.reject(prematureClose()),
  });
  await assert.rejects(() => client.complete({}), LlmUnavailableError);
  const before = metricCalls.length;
  await assert.rejects(
    () => client.complete({}),
    (e) => e instanceof LlmUnavailableError && e.reason === "circuit-open",
  );
  assert.equal(metricCalls.length, before + 1, "genau EINE Metrik fuer den Breaker-open-Call");
  const m = metricCalls[metricCalls.length - 1];
  assert.equal(m.outcome, "breaker-open");
  assert.equal(m.attempts, 0);
  assert.equal(m.breakerState, "open");
  assert.deepEqual(Object.keys(m).sort(), ["attempts", "breakerState", "outcome"]);
});

test("T-CP2-13: Metrik-Stub wird je Outcome einmal mit der fixierten Form gerufen (kein PII)", async () => {
  const ok = clientWith({ create: () => Promise.resolve({ id: "x" }) });
  await ok.client.complete({ secret: "do-not-leak" });
  assert.equal(ok.metricCalls.length, 1);
  const m = ok.metricCalls[0];
  assert.equal(m.outcome, "success");
  assert.equal(typeof m.attempts, "number");
  assert.equal(typeof m.latencyMs, "number");
  assert.equal(typeof m.breakerState, "string");
  assert.deepEqual(Object.keys(m).sort(), ["attempts", "breakerState", "latencyMs", "outcome"]);

  const bad = clientWith({ create: () => Promise.reject(apiError(401)) });
  await assert.rejects(() => bad.client.complete({}));
  assert.equal(bad.metricCalls.length, 1);
  assert.equal(bad.metricCalls[0].outcome, "non-transient");
});

test("AL-P7-17: attemptReachedProvider trennt 'nie rausgegangen' von 'war auf der Leitung'", () => {
  assert.equal(
    attemptReachedProvider(new LlmUnavailableError("retries-exhausted")),
    true,
  );
  assert.equal(
    attemptReachedProvider(new LlmUnavailableError("circuit-open")),
    false,
  );
  assert.equal(attemptReachedProvider(new Error("4xx")), false);
  assert.equal(attemptReachedProvider(null), false);
});
