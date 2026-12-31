import { test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { inboundAbgewiesen } from "../../src/begriffe/inbound-bridge-state.ts";
import { inboundElPathFor } from "../../src/begriffe/inbound-path-decision.ts";

const MARKER_ZEITPUNKT = "2026-09-15T09:00:00.000Z";

for (const { name, sipPassword, erwartet } of [
  { name: "vollständiger Zugang geht an ElevenLabs", sipPassword: "p".repeat(32), erwartet: true },
  { name: "Passwort mit 31 Zeichen geht nicht an ElevenLabs", sipPassword: "p".repeat(31), erwartet: false },
]) {
  test(`Eingehender Anruf: ${name}`, () => {
    const elevenLabsInbound = { sipUser: "iex-a9-sip-benutzer", sipPassword, initWebhookToken: "t".repeat(32) };
    assert.equal(inboundElPathFor({ config: { voice: { elevenLabsInbound } } }), erwartet);
  });
}

const ABGEWIESEN_FAELLE = [
  { name: "Budget-Profil mit Marker", call: { costProfile: KOSTENPROFIL.TELNYX_INBOUND_BUDGET, elFallbackAt: MARKER_ZEITPUNKT }, erwartet: true },
  { name: "Budget-Profil ohne Marker", call: { costProfile: KOSTENPROFIL.TELNYX_INBOUND_BUDGET, elFallbackAt: null }, erwartet: false },
  { name: "EL-Profil mit Marker (Rueckfall)", call: { costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI, elFallbackAt: MARKER_ZEITPUNKT }, erwartet: false },
  { name: "EL-Profil wartend", call: { costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI, elFallbackAt: null }, erwartet: false },
  { name: "kein Call", call: null, erwartet: false },
  { name: "Outbound-Profil mit Marker", call: { costProfile: KOSTENPROFIL.TELNYX_BUDGET, elFallbackAt: MARKER_ZEITPUNKT }, erwartet: false },
];

for (const fall of ABGEWIESEN_FAELLE) {
  test(`IEX-A9-6: inboundAbgewiesen - ${fall.name} -> ${fall.erwartet}`, () => {
    assert.equal(inboundAbgewiesen(fall.call), fall.erwartet);
  });
}
