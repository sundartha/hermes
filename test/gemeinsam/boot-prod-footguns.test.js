import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufPglite, starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { STRIPE_START_LIVE_SCHLUESSEL } from "./erfundene-geheimnisse.js";

const ZEITGRENZE_MS = 120_000;

const HOSTING_STARTFAEHIG = {
  RENDER_EXTERNAL_URL: "https://agent.onrender.com",
  MINUTEN_BESTAND_STARTER: "30",
  DASHBOARD_PASSWORD: "prod-geheim",
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  STRIPE_SECRET_KEY: STRIPE_START_LIVE_SCHLUESSEL,
  BETTERSTACK_ALERT_URL: "https://in.logs.betterstack.com/x",
};

async function hochgefahren(t, env) {
  const srv = await starteHermesAufPglite({ env });
  t.after(() => srv.stop());
  await srv.warteBis(t, () => /laeuft auf/.test(srv.stdout));
  return srv;
}

test("Hosting mit Sperrgrund (DASHBOARD_PASSWORD fehlt): Hermes endet mit Exit 1, nennt die Variable und läuft nicht", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({ env: { ...HOSTING_STARTFAEHIG, DASHBOARD_PASSWORD: "" } });
  assert.equal(code, 1, `erwartet Exit 1, Ausgabe:\n${output}`);
  assert.match(output, /\[boot\] Start abgebrochen/);
  assert.match(output, /DASHBOARD_PASSWORD/);
  assert.doesNotMatch(output, /Gateway laeuft/, "darf NICHT gestartet sein");
});

test("Hosting ohne Sperrgrund, Nummernkauf mit TELNYX_CONNECTION_ID: Hermes startet, /healthz 200, kein Befund zu PUBLIC_URL oder TELNYX_CONNECTION_ID", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await hochgefahren(t, { ...HOSTING_STARTFAEHIG, PROVISIONING_ENABLED: "true", TELNYX_CONNECTION_ID: "conn_x" });
  const antwort = await abrufMitFrist(`${srv.localUrl}/healthz`);
  assert.equal(antwort.status, 200, srv.stdout);
  assert.doesNotMatch(srv.stdout, /Boot wird verweigert/);
  assert.doesNotMatch(srv.stdout, /PUBLIC_URL/);
  assert.doesNotMatch(srv.stdout, /TELNYX_CONNECTION_ID/);
});

test("Nummernkauf ohne TELNYX_CONNECTION_ID: das Startlog warnt und nennt die Variable", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await hochgefahren(t, { PROVISIONING_ENABLED: "true", TELNYX_CONNECTION_ID: "" });
  assert.match(srv.stdout, /\[boot\] Konfig-Warnung: .*TELNYX_CONNECTION_ID/);
});
