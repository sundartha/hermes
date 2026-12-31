import assert from "node:assert/strict";
import { test } from "node:test";

import { alarmEingangArt } from "../../src/begriffe/alarm-eingang.ts";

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
])
  test(`Alarme gehen nie an einen anderen Dienst oder unverschlüsselt hinaus: ${adresse}`, () => {
    assert.equal(alarmEingangArt(adresse), null);
  });
