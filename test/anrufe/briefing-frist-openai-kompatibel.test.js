import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { schalteNebenkanaeleAb } from "../helpers.js";
import { LLM_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { MANDANT, starteAnrufRoute } from "../gemeinsam/anrufstart-route.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const FRIST_MS = 50;

let ablehnen = false;
let anfragen = 0;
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
globalThis.fetch = async (_url, { signal }) => {
  anfragen += 1;
  return ablehnen ? new Response("{}", { status: HTTP_BAD_REQUEST }) : ohneAntwortBisAbbruch(signal);
};
beforeEach(() => {
  anfragen = 0;
});

const { oeffneFassadeAufTestdatenbank } = await import("../pg-helpers.js");
const { speicher, db } = await oeffneFassadeAufTestdatenbank();
await db.query(`INSERT INTO tenant (id, status, owner_name) VALUES ($1, 'active', $2)`, [MANDANT, "Jonas Beispiel"]);
const { makeCallRoutes } = await import("../../src/anrufe/routen/api-calls.ts");

after(() => {
  globalThis.fetch = echterAbruf;
  return new Promise((resolve) => offeneLeitung.close(resolve));
});

async function startStatus() {
  const route = await starteAnrufRoute({ makeCallRoutes, speicher, jetztMs: () => 0 });
  try {
    return (await route.anlegen("Termin verschieben")).status;
  } finally {
    await route.schliesse();
  }
}

test("7028-A3: antwortet der OpenAI-kompatible Anbieter nicht auf das Briefing, startet der Anruf nach der Frist trotzdem", async () => {
  ablehnen = false;
  assert.equal(await startStatus(), HTTP_OK);
  assert.equal(anfragen, 1, "Vorbedingung: das Briefing wurde angefragt");
});

test("7028-A3: lehnt der OpenAI-kompatible Anbieter das Briefing ab, startet der Anruf trotzdem", async () => {
  ablehnen = true;
  assert.equal(await startStatus(), HTTP_OK);
  assert.equal(anfragen, 1, "Vorbedingung: das Briefing wurde angefragt");
});
