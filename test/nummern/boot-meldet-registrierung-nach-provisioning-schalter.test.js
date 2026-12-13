import test from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { EL_REGISTRIERUNG_BOOT_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const ZEITGRENZE_MS = 120_000;
const BOOT_ENV = Object.freeze({
  ELEVENLABS_API_KEY: EL_REGISTRIERUNG_BOOT_SCHLUESSEL,
  ELEVENLABS_AGENT_ID: "agent_boot",
});

test("Boot ohne Provisioning meldet die Nummernregistrierung als nicht eingehaengt und nie als eingehaengt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({ env: { ...BOOT_ENV, PROVISIONING_ENABLED: "false" } });
  try {
    await srv.warteBis(t, () => /\[boot\] Konfig-Warnung: ElevenLabs-Nummernregistrierung NICHT eingehaengt/.test(srv.stdout));
    assert.doesNotMatch(srv.stdout, /ElevenLabs-Nummernregistrierung: eingehaengt/);
  } finally {
    await srv.stop();
  }
});

test("Boot mit Provisioning meldet die Nummernregistrierung als eingehaengt und ohne Warnung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({ env: { ...BOOT_ENV, PROVISIONING_ENABLED: "true" } });
  try {
    await srv.warteBis(t, () => /\[boot\] ElevenLabs-Nummernregistrierung: eingehaengt/.test(srv.stdout));
    assert.doesNotMatch(srv.stdout, /Nummernregistrierung NICHT eingehaengt/);
  } finally {
    await srv.stop();
  }
});
