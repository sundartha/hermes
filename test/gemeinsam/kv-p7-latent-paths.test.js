import { test } from "node:test";
import assert from "node:assert/strict";
import { latentCostPathFindings, LATENT_COST_PATH_FINDING } from "../../src/boot-guard.ts";
import { ttsQuotaCoverageBannerLine } from "../../src/boot.js";
import { recordTtsCharacters, platformTtsUsageView } from "../../src/store/state-ops.js";
import { emptyPlatformTtsUsage } from "../../src/store/leerzustaende.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const CFG = { ttsCharacterQuota: 1000, ttsCharacterQuotaWarnPercent: 75, ttsQuotaCycleAnchorDay: 3 };
const NOW_ISO = "2026-08-15T10:00:00.000Z";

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

test("KV-P7-10 (Regression): recordTtsCharacters bucht unveraendert global UND auf den Kostentraeger", () => {
  const ansicht = { platformTtsUsage: emptyPlatformTtsUsage(), kostenstelleZeichen: 0 };
  const result = recordTtsCharacters(ansicht, 238, CFG, NOW_ISO);
  assert.equal(result.changed, true);
  assert.equal(platformTtsUsageView(ansicht, CFG, NOW_ISO).characters, 238);
  assert.equal(ansicht.kostenstelleZeichen, 238, "Aufteilung ist verhaltensgleich zum Bestand");
});

test("KV-P7-14: ttsQuotaCoverageBannerLine nennt die Quote und den UNTERGRENZE-Vorbehalt", () => {
  const line = ttsQuotaCoverageBannerLine({ ttsCharacterQuota: 39981 });
  assert.match(line, /39981/);
  assert.match(line, /UNTERGRENZE/);
});

test("KV-P7-15: Standardkonfiguration (alle Flags aus) -> kein neuer Befund, /healthz 200, Kontingent-Zeile im Banner", async () => {
  const srv = await starteHermesAufPglite();
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.doesNotMatch(srv.stdout, /die von diesem Pfad selbst synthetisierten Zeichen/);
    assert.match(
      srv.stdout,
      /ElevenLabs-Kontingent: TTS_CHARACTER_QUOTA=\d+ Zeichen\/Zyklus \| Relay-Verbrauch: nachtraeglich ueber den Ist-Abgleich gezaehlt \(UNTERGRENZE - nur belegte Anrufe\)/,
    );
  } finally {
    await srv.stop();
  }
});
