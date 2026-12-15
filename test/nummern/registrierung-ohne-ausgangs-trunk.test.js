import test from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { EL_REGISTRIERUNG_BOOT_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const ZEITGRENZE_MS = 120_000;
const BOOT_ENV = Object.freeze({
  PROVISIONING_ENABLED: "true",
  ELEVENLABS_API_KEY: EL_REGISTRIERUNG_BOOT_SCHLUESSEL,
  ELEVENLABS_AGENT_ID: "agent_boot",
});

test("Boot: mit PROVISIONING_ENABLED allein ist die Nummernregistrierung eingehaengt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({ env: BOOT_ENV });
  try {
    await srv.warteBis(t, () => /\[boot\] ElevenLabs-Nummernregistrierung: eingehaengt/.test(srv.stdout));
    assert.doesNotMatch(srv.stdout, /NICHT eingehaengt/);
    assert.doesNotMatch(srv.stdout, /TELNYX_SIP_TRUNK/);
  } finally {
    await srv.stop();
  }
});

test("Boot: ohne PROVISIONING_ENABLED nennt die Warnung nur diesen einen Schalter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({ env: { ...BOOT_ENV, PROVISIONING_ENABLED: "false" } });
  try {
    await srv.warteBis(t, () => /ElevenLabs-Nummernregistrierung NICHT eingehaengt/.test(srv.stdout));
    assert.match(
      srv.stdout,
      /NICHT eingehaengt \(PROVISIONING_ENABLED muss true sein\) - neue DIDs werden nicht bei ElevenLabs registriert, ausgehende Anrufe von DIDs ohne Registrierung brechen ab\./,
    );
  } finally {
    await srv.stop();
  }
});
