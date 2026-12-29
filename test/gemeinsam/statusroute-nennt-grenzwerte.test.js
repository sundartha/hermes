import assert from "node:assert/strict";
import { after, test } from "node:test";

import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufen, bearer, FALSCHER_SCHLUESSEL, HTTP_OK, INSTANZ, pruefeAbgelehnt, SCHLUESSEL } from "./statusroute-hilfe.mjs";

const AUSGEHEND_JE_KUNDE = 2;
const EINGESTELLT = Object.freeze({
  MAX_CALLS_PER_HOUR: 51,
  PER_TARGET_CALL_CAP: 7,
  PER_TARGET_WINDOW_MS: 3_600_001,
  MINUTEN_STARTER: [31, 32],
  MINUTEN_PLUS: [61],
  MINUTEN_PRO: [121],
  FRISTEN_TAKT_MS: 14_001,
  RATE_LIMIT_PER_MIN: 5001,
  LOGIN_RATE_LIMIT_PER_MIN: 3001,
  SERVER_INSTANCES: 2,
  ELEVENLABS_PLAETZE: 41,
  ELEVENLABS_PLAETZE_RESERVE: 3,
  TELNYX_PLAETZE: 81,
  TELNYX_PLAETZE_RESERVE: 9,
});
const alsUmgebung = Object.fromEntries(Object.entries(EINGESTELLT).map(([name, wert]) => [name, String(wert)]));

const server = await starteHermesAufPglite({ env: { HERMES_STATUS_TOKEN: SCHLUESSEL, RENDER_INSTANCE_ID: INSTANZ, ...alsUmgebung } });
after(() => server.stop());

test("Statusroute: nennt unter grenzen jeden wirksamen Grenzwert unter dem Namen seiner Einstellung, die Minuten je Tarif als Liste in der Reihenfolge der Preise", async () => {
  const antwort = await abrufen(server.localUrl);
  assert.equal(antwort.status, HTTP_OK);
  assert.deepEqual(JSON.parse(antwort.text).grenzen, { ...EINGESTELLT, AUSGEHEND_JE_KUNDE });
});

test("Statusroute: nennt unter instanz dieselbe Instanz wie /healthz, damit sich Grenzwerte einer Instanz zuordnen lassen", async () => {
  const [status, healthz] = [await abrufen(server.localUrl), await abrufen(server.localUrl, { pfad: "/healthz" })].map(({ text }) => JSON.parse(text).instanz);
  assert.deepEqual({ status, healthz }, { status: INSTANZ, healthz: INSTANZ });
});

for (const [name, authorization] of [
  ["ohne Schluessel", null],
  ["mit falschem Schluessel", bearer(FALSCHER_SCHLUESSEL)],
]) {
  test(`Statusroute: ${name} kommt 401 ohne Grenzwerte`, async () => {
    pruefeAbgelehnt(await abrufen(server.localUrl, { authorization }));
  });
}
