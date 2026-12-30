import { after, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { schalteNebenkanaeleAb } from "../helpers.js";
import { LLM_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { MANDANT, starteAnrufRoute } from "../gemeinsam/anrufstart-route.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const FRIST_MS = 50;

let ablehnen = false;
schalteNebenkanaeleAb();
process.env.LLM_PROVIDER = "openai-kompatibel";
process.env.LLM_BASE_URL = "https://anbieter.test/v1";
process.env.LLM_API_KEY = LLM_SCHLUESSEL_BEISPIEL;
process.env.PRECALL_BRIEFING_ENABLED = "true";
process.env.ASSISTANT_CONTEXT_ENABLED = "true";
process.env.PRECALL_BRIEFING_TIMEOUT_MS = String(FRIST_MS);

const offeneLeitung = http.createServer();
await new Promise((resolve) => offeneLeitung.listen(0, "127.0.0.1", resolve));
const echterAbruf = globalThis.fetch;
const ohneAntwortBisAbbruch = (signal) =>
  new Promise((_loese, wirf) => {
    signal.addEventListener("abort", () => wirf(signal.reason));
  });
globalThis.fetch = async (_url, { signal }) =>
  ablehnen ? new Response("{}", { status: HTTP_BAD_REQUEST }) : ohneAntwortBisAbbruch(signal);

const { oeffneFassadeAufTestdatenbank } = await import("../pg-helpers.js");
const { speicher, db } = await oeffneFassadeAufTestdatenbank();
await db.query(`INSERT INTO tenant (id, status, owner_name) VALUES ($1, 'active', $2)`, [MANDANT, "Jonas Beispiel"]);
const { makeCallRoutes } = await import("../../src/anrufe/routen/api-calls.ts");

after(() => {
  globalThis.fetch = echterAbruf;
  return new Promise((resolve) => offeneLeitung.close(resolve));
});

async function briefingZeilen() {
  const route = await starteAnrufRoute({ makeCallRoutes, speicher, jetztMs: () => 0 });
  try {
    const { status } = await route.anlegen("Termin verschieben");
    assert.equal(status, HTTP_OK);
    return route.zeilen.filter((zeile) => zeile.startsWith("[precall-briefing] uebersprungen"));
  } finally {
    await route.schliesse();
  }
}

test("7028-A3: laeuft beim OpenAI-kompatiblen Anbieter die Frist ab, steht timeout in der Logzeile", async () => {
  ablehnen = false;
  assert.deepEqual(await briefingZeilen(), ["[precall-briefing] uebersprungen: timeout"]);
});

test("7028-A3: lehnt der OpenAI-kompatible Anbieter ab, steht die Ablehnung und nicht timeout in der Logzeile", async () => {
  ablehnen = true;
  assert.deepEqual(await briefingZeilen(), ["[precall-briefing] uebersprungen: OpenAI-kompatibler Anbieter: HTTP 400"]);
});
