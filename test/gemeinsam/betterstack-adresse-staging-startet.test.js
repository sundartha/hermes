import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufPglite, starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { PFLICHT_SCHLUESSEL_GESETZT } from "../helpers/pflicht-umgebung.js";

const PRODUKTION = {
  RENDER_EXTERNAL_URL: "https://agent.onrender.com",
  MINUTEN_BESTAND_STARTER: "30",
  DASHBOARD_PASSWORD: "prod-geheim",
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
};
const STAGING = {
  ...PFLICHT_SCHLUESSEL_GESETZT,
  TELNYX_API_BASE: "http://127.0.0.1:9",
  ELEVENLABS_ENVIRONMENT: "staging",
};
const GUELTIG = "https://in.logs.betterstack.com/geheimes-token-4711";
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;

async function startetMitHealthz(t, env) {
  const srv = await starteHermesAufPglite({ env: { ...PRODUKTION, ...env } });
  try {
    await srv.warteBis(t, () => /laeuft auf/.test(srv.stdout));
    const antwort = await abrufMitFrist(`http://127.0.0.1:${srv.port}/healthz`);
    return { status: antwort.status, stdout: srv.stdout };
  } finally {
    await srv.stop();
  }
}

for (const adresse of ["", "http://x", "https://evilbetterstack.com/x"]) {
  test(`Staging ohne nutzbare Better-Stack-Adresse (${adresse || "leer"}): startet, healthz 200, Warnung im Log`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { status, stdout } = await startetMitHealthz(t, {
      ...STAGING,
      BETTERSTACK_ALERT_URL: adresse,
    });
    assert.equal(status, HTTP_OK);
    assert.match(stdout, /\[boot\] Konfig-Warnung: BETTERSTACK_ALERT_URL ist leer/);
  });
}

test("Staging mit gueltiger Adresse: startet ohne Warnung, Adresse nicht im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { status, stdout } = await startetMitHealthz(t, {
    ...STAGING,
    BETTERSTACK_ALERT_URL: GUELTIG,
  });
  assert.equal(status, HTTP_OK);
  assert.doesNotMatch(stdout, /BETTERSTACK_ALERT_URL/);
  assert.doesNotMatch(stdout, /geheimes-token-4711/);
});

for (const umgebung of ["production", undefined]) {
  test(`Live (ELEVENLABS_ENVIRONMENT=${umgebung ?? "ungesetzt"}) ohne Adresse: Start verweigert`, async () => {
    const env = { ...PRODUKTION, BETTERSTACK_ALERT_URL: "" };
    if (umgebung) env.ELEVENLABS_ENVIRONMENT = umgebung;
    const { code, output } = await starteHermesAufPgliteBisAbbruch({ env });
    assert.equal(code, 1, output);
    assert.match(output, /BETTERSTACK_ALERT_URL/);
  });
}
