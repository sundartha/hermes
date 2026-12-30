import { test } from "node:test";
import assert from "node:assert/strict";
import { latentCostPathFindings, LATENT_COST_PATH_FINDING } from "../../src/konfiguration/boot-guard.ts";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ENTFALLENE_EINSTELLUNGEN = Object.freeze({
  TTS_CHARACTER_QUOTA: "0",
  TTS_CHARACTER_QUOTA_WARN_PERCENT: "unsinn",
  TTS_QUOTA_CYCLE_ANCHOR_DAY: "99",
});

test("KV-P7-1: ELEVENLABS_PLAY_TTS_ENABLED=true -> genau ein Befund PLAY_TTS_UNPRICED mit Handlung", () => {
  const findings = latentCostPathFindings({
    playTtsEnabled: true,
    elInboundCarrierHasCollector: true,
  });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, LATENT_COST_PATH_FINDING.PLAY_TTS_UNPRICED);
  assert.equal(findings[0].fatal, false, "WARN, kein Boot-Refusal");
  assert.match(findings[0].message, /ELEVENLABS_PLAY_TTS_ENABLED/);
  assert.match(findings[0].message, /Handlung:/, "P8: die Meldung nennt eine Handlung, nicht nur den Fehler");
});

test("KV-P7-2 (Gegenbeispiel): ELEVENLABS_PLAY_TTS_ENABLED=false, Budget-Engine -> kein Befund, Boot laeuft normal", () => {
  const findings = latentCostPathFindings({
    playTtsEnabled: false,
    elInboundCarrierHasCollector: true,
  });
  assert.deepEqual(findings, []);
});

test("KV-P7-15: Standardkonfiguration (alle Flags aus) -> kein neuer Befund, /healthz 200", async () => {
  const srv = await starteHermesAufTestdatenbank();
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.doesNotMatch(srv.stdout, /die von diesem Pfad selbst synthetisierten Zeichen/);
  } finally {
    await srv.stop();
  }
});

test("Stehen die entfallenen Einstellungen der Zeichengrenze noch mit unsinnigen Werten in der Umgebung, startet Hermes normal und erwaehnt sie nicht", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: ENTFALLENE_EINSTELLUNGEN });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
    const erwaehnt = Object.keys(ENTFALLENE_EINSTELLUNGEN).filter((name) => srv.stdout.includes(name));
    assert.deepEqual(erwaehnt, [], "das Log nennt Einstellungen, die Hermes nicht mehr beachtet");
  } finally {
    await srv.stop();
  }
});
