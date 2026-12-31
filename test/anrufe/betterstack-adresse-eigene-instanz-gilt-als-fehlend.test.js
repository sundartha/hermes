import assert from "node:assert/strict";
import { test } from "node:test";

import { alarmEingangArt } from "../../src/begriffe/alarm-eingang.ts";
import { SLACK_WEBHOOK_ADRESSE, SLACK_WEBHOOK_GEHEIMER_TEIL, SLACK_WEBHOOK_PFAD } from "../gemeinsam/erfundene-geheimnisse.js";

const ohneGeheimnis = (adresse) => adresse.replace(SLACK_WEBHOOK_GEHEIMER_TEIL, "…");

for (const adresse of [
  "https://in.logs.betterstack.com/eingang",
  "https://betterstack.com/eingang",
  "https://uptime.betteruptime.com/api/v1/incoming-webhook/eingang",
  "http://127.0.0.1:4711/eingang",
  "http://127.0.0.1:4711",
])
  test(`Alarme gehen an Better Stack oder den eigenen Rechner: ${adresse}`, () => {
    assert.equal(alarmEingangArt(adresse), "better-stack");
  });

test("Alarme gehen an Slack, wenn die Adresse ein Slack-Webhook ist", () => {
  assert.equal(alarmEingangArt(SLACK_WEBHOOK_ADRESSE), "slack");
});

for (const adresse of [
  "https://vodafone-agent.onrender.com/healthz?eingang",
  "https://evilbetterstack.com/eingang",
  "https://betterstack.com.evil.example/eingang",
  "https://betterstack.com@evil.example/eingang",
  "http://in.logs.betterstack.com/eingang",
  "http://localhost:4711/eingang",
  "http://127.0.0.1.evil.example/eingang",
  "http://127.0.0.1:4711.evil.example/eingang",
  "https://fremd.example/?ziel=http://127.0.0.1:4711/eingang",
  "kein-url",
  `http://hooks.slack.com/services/${SLACK_WEBHOOK_PFAD}`,
  `https://hooks.slack.com.evil.example/services/${SLACK_WEBHOOK_PFAD}`,
  `https://evilhooks.slack.com/services/${SLACK_WEBHOOK_PFAD}`,
  `https://x.hooks.slack.com/services/${SLACK_WEBHOOK_PFAD}`,
  `https://hooks.slack.com@evil.example/services/${SLACK_WEBHOOK_PFAD}`,
  `https://nutzer:pw@hooks.slack.com/services/${SLACK_WEBHOOK_PFAD}`,
  `https://hooks.slack.com:8443/services/${SLACK_WEBHOOK_PFAD}`,
  `https://hooks.slack.com/triggers/${SLACK_WEBHOOK_PFAD}`,
  `https://slack.com/services/${SLACK_WEBHOOK_PFAD}`,
])
  test(`Alarme gehen nie an einen anderen Dienst oder unverschlüsselt hinaus: ${ohneGeheimnis(adresse)}`, () => {
    assert.equal(alarmEingangArt(adresse), null);
  });
