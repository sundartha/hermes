import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { createLlmProvider } from "../../src/elevenlabs/llm/registry.ts";
import { inCallSearchProvider } from "../../src/elevenlabs/research/registry.ts";
import { makeConfigOverrides, withFetch } from "../helpers.js";
import { mitKurzerFrist } from "./kurze-antwortfrist.mjs";
import { OPENAI_KOMPATIBEL } from "./openai-anbieter.js";

const { withConfigOverrides } = makeConfigOverrides(config);
const EXA = { exaApiKey: "exa-test" };
const ANFRAGE = { model: "deepseek-v4-pro", system: "S", messages: [] };
const EXA_FRIST_MS = 4321;
const ANBIETER_FRIST_MS = 120_000;

function wartetBisAbbruch(_url, init) {
  return new Promise((_resolve, reject) => {
    if (init.signal.aborted) reject(init.signal.reason);
    init.signal.addEventListener("abort", () => reject(init.signal.reason));
  });
}

async function fehlerVon(versuch) {
  try {
    await versuch();
  } catch (fehler) {
    return fehler;
  }
  return null;
}

test("OpenAI-kompatibler Anbieter: bricht der Aufrufer die Anfrage ab, kommt sein Abbruchgrund an und nicht die Frist", async () => {
  const aufrufer = new AbortController();
  aufrufer.abort();
  let fehler = null;
  await withConfigOverrides(OPENAI_KOMPATIBEL, () =>
    mitKurzerFrist(async () => {
      const provider = createLlmProvider();
      fehler = await withFetch(wartetBisAbbruch, () =>
        fehlerVon(() => provider.complete({ ...ANFRAGE, signal: aufrufer.signal })),
      );
    }),
  );
  assert.equal(fehler?.name, "AbortError");
});

test("OpenAI-kompatibler Anbieter: ohne Antwort bricht die Anfrage an der Frist ab und die Frist erreicht fetch nicht als Option", async () => {
  const gesehen = [];
  let fehler = null;
  const fristen = await withConfigOverrides(OPENAI_KOMPATIBEL, () =>
    mitKurzerFrist(async () => {
      const provider = createLlmProvider();
      fehler = await withFetch(
        (url, init) => {
          gesehen.push(init);
          return wartetBisAbbruch(url, init);
        },
        () => fehlerVon(() => provider.complete(ANFRAGE)),
      );
    }),
  );
  assert.equal(fehler?.name, "TimeoutError");
  assert.equal(fristen.length, 1);
  assert.equal("fristMs" in gesehen[0], false);
  assert.deepEqual(fristen, [ANBIETER_FRIST_MS]);
  assert.equal(gesehen[0].method, "POST");
  assert.equal(gesehen[0].headers.authorization, `Bearer ${OPENAI_KOMPATIBEL.llmApiKey}`);
});

const SICHERUNG_MS = 500;

async function anfrageMitAufrufer({ aufrufer, beiFetch }) {
  const gesehen = [];
  let fehler = null;
  const fristen = await withConfigOverrides(OPENAI_KOMPATIBEL, () =>
    mitKurzerFrist(async () => {
      const provider = createLlmProvider();
      fehler = await withFetch(
        (url, init) => {
          gesehen.push({ abgebrochenBeiUebergabe: init.signal.aborted });
          beiFetch?.();
          return wartetBisAbbruch(url, init);
        },
        () => fehlerVon(() => provider.complete({ ...ANFRAGE, signal: aufrufer.signal })),
      );
    }),
  );
  return { fehler, fristen, gesehen };
}

test("OpenAI-kompatibler Anbieter: lebt das Signal des Aufrufers und läuft die Frist ab, kommt TimeoutError und die Frist bleibt gesetzt", async () => {
  const aufrufer = new AbortController();
  AbortSignal.timeout(SICHERUNG_MS).addEventListener("abort", () =>
    aufrufer.abort(new DOMException("Sicherung: die Frist wurde überschrieben", "AbortError")),
  );
  const { fehler, fristen, gesehen } = await anfrageMitAufrufer({ aufrufer });
  assert.equal(fehler?.name, "TimeoutError");
  assert.deepEqual(fristen, [ANBIETER_FRIST_MS]);
  assert.deepEqual(gesehen, [{ abgebrochenBeiUebergabe: false }]);
  assert.equal(aufrufer.signal.aborted, false);
});

test("OpenAI-kompatibler Anbieter: bricht der Aufrufer während der laufenden Anfrage ab, kommt sein Abbruchgrund an", async () => {
  const aufrufer = new AbortController();
  const grund = new DOMException("Aufrufer hat abgebrochen", "AbortError");
  const { fehler, fristen, gesehen } = await anfrageMitAufrufer({
    aufrufer,
    beiFetch: () => queueMicrotask(() => aufrufer.abort(grund)),
  });
  assert.equal(fehler, grund);
  assert.deepEqual(fristen, [ANBIETER_FRIST_MS]);
  assert.deepEqual(gesehen, [{ abgebrochenBeiUebergabe: false }]);
});

test("OpenAI-kompatibler Anbieter: ist das Signal des Aufrufers schon abgebrochen, ist es das auch bei der Übergabe an fetch", async () => {
  const aufrufer = new AbortController();
  const grund = new DOMException("Aufrufer war schneller", "AbortError");
  aufrufer.abort(grund);
  const { fehler, gesehen } = await anfrageMitAufrufer({ aufrufer });
  assert.equal(fehler, grund);
  assert.deepEqual(gesehen, [{ abgebrochenBeiUebergabe: true }]);
});

async function exaSuche(fetchImpl) {
  let ergebnis = null;
  const fristen = await withConfigOverrides(EXA, () =>
    mitKurzerFrist(async () => {
      ergebnis = await withFetch(fetchImpl, () =>
        inCallSearchProvider().searchFacts({ query: "x", timeoutMs: EXA_FRIST_MS }),
      );
    }),
  );
  return { ergebnis, fristen };
}

test("Exa-Suche: bleibt die Antwort aus, meldet sie timeout und reicht die Frist als Wartezeit weiter", async () => {
  const { ergebnis, fristen } = await exaSuche(wartetBisAbbruch);
  assert.deepEqual(ergebnis, { ok: false, reason: "timeout" });
  assert.deepEqual(fristen, [EXA_FRIST_MS]);
});

test("Exa-Suche: ein Netzfehler wird als error gemeldet, auch ohne Fehlerobjekt", async () => {
  const netz = await exaSuche(() => Promise.reject(new TypeError("fetch failed")));
  assert.deepEqual(netz.ergebnis, { ok: false, reason: "error" });
  const leer = await exaSuche(() => Promise.reject(undefined));
  assert.deepEqual(leer.ergebnis, { ok: false, reason: "error" });
});

test("Exa-Suche: ein abgebrochener Abruf wird wie eine Frist als timeout gemeldet", async () => {
  const { ergebnis } = await exaSuche(() => Promise.reject(new DOMException("abgebrochen", "AbortError")));
  assert.deepEqual(ergebnis, { ok: false, reason: "timeout" });
});
