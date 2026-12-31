import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { SLACK_WEBHOOK_ADRESSE, SLACK_WEBHOOK_GEHEIMER_TEIL, STRIPE_START_LIVE_SCHLUESSEL } from "./erfundene-geheimnisse.js";

const ZEITGRENZE_MS = 120_000;

const SLACK_NICHT_ERREICHEN = `
const echtesFetch = globalThis.fetch;
globalThis.fetch = (ziel, init) =>
  String(ziel).includes("hooks.slack.com") ? Promise.resolve(new Response("ok")) : echtesFetch(ziel, init);
`;

const PRODUKTION = {
  RENDER_EXTERNAL_URL: "https://agent.onrender.com",
  DASHBOARD_PASSWORD: "prod-geheim",
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  STRIPE_SECRET_KEY: STRIPE_START_LIVE_SCHLUESSEL,
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript,${encodeURIComponent(SLACK_NICHT_ERREICHEN)}`.trim(),
};

test("Produktion mit Slack-Webhook als Alarm-Eingang startet, die Adresse steht nicht im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({ env: { ...PRODUKTION, BETTERSTACK_ALERT_URL: SLACK_WEBHOOK_ADRESSE } }).catch((fehler) =>
    assert.fail(`Produktion mit Slack-Eingang muss starten: ${fehler.message.replaceAll(SLACK_WEBHOOK_GEHEIMER_TEIL, "…")}`),
  );
  try {
    await srv.warteBis(t, () => /laeuft auf/.test(srv.stdout));
    assert.equal(srv.stdout.includes(SLACK_WEBHOOK_GEHEIMER_TEIL), false, "der geheime Pfadteil steht nie im Log");
  } finally {
    await srv.stop();
  }
});
