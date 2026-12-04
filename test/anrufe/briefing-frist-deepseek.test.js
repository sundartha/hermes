import { after, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { schalteNebenkanaeleAb } from "../helpers.js";

const MANDANT = "T";
const HTTP_BAD_REQUEST = 400;
const FRIST_MS = 50;

let ablehnen = false;
schalteNebenkanaeleAb();
process.env.LLM_PROVIDER = "deepseek";
process.env.DEEPSEEK_API_KEY = "test-7028-key";
process.env.PRECALL_BRIEFING_ENABLED = "true";
process.env.ASSISTANT_CONTEXT_ENABLED = "true";
process.env.PRECALL_BRIEFING_TIMEOUT_MS = String(FRIST_MS);

const offeneLeitung = http.createServer();
await new Promise((resolve) => offeneLeitung.listen(0, "127.0.0.1", resolve));
const echterAbruf = globalThis.fetch;
function ohneAntwortBisAbbruch(signal) {
  return new Promise((_loese, wirf) => {
    signal.addEventListener("abort", () => wirf(signal.reason));
  });
}
globalThis.fetch = async (_url, { signal }) =>
  ablehnen ? new Response("{}", { status: HTTP_BAD_REQUEST }) : ohneAntwortBisAbbruch(signal);

const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
const { db } = await oeffneFassadeAufPglite();
await db.query(`INSERT INTO tenant (id, status, owner_name) VALUES ($1, 'active', $2)`, [MANDANT, "Jonas Beispiel"]);
const { fetchPrecallBriefing } = await import("../../src/precall-briefing.js");

after(() => {
  globalThis.fetch = echterAbruf;
  return new Promise((resolve) => offeneLeitung.close(resolve));
});

async function warnungen() {
  const zeilen = [];
  const { warn } = console;
  console.warn = (...teile) => zeilen.push(teile.join(" "));
  try {
    const ergebnis = await fetchPrecallBriefing({ objective: "Termin verschieben", tenantId: MANDANT });
    assert.equal(ergebnis, null);
    return zeilen.filter((zeile) => zeile.startsWith("[precall-briefing] uebersprungen"));
  } finally {
    console.warn = warn;
  }
}

test("7028-A3: laeuft beim Anbieter deepseek die Frist ab, steht timeout in der Logzeile", async () => {
  ablehnen = false;
  assert.deepEqual(await warnungen(), ["[precall-briefing] uebersprungen: timeout"]);
});

test("7028-A3: lehnt deepseek ab, steht die Ablehnung und nicht timeout in der Logzeile", async () => {
  ablehnen = true;
  assert.deepEqual(await warnungen(), ["[precall-briefing] uebersprungen: DeepSeek-Adapter: HTTP 400"]);
});
