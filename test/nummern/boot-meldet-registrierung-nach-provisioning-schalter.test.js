import test from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { EL_REGISTRIERUNG_BOOT_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const ZEITGRENZE_MS = 120_000;
const EINGEHAENGT = /Nummernregistrierung: eingehaengt/;
const NICHT_EINGEHAENGT = /Nummernregistrierung NICHT eingehaengt/;

const starte = (provisioning) =>
  starteHermesAufPglite({
    env: { PROVISIONING_ENABLED: provisioning, ELEVENLABS_API_KEY: EL_REGISTRIERUNG_BOOT_SCHLUESSEL, ELEVENLABS_AGENT_ID: "agent_boot" },
  });

test("Boot: mit PROVISIONING_ENABLED allein ist die Nummernregistrierung eingehaengt, ohne Warnung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starte("true");
  try {
    await srv.warteBis(t, () => EINGEHAENGT.test(srv.stdout));
    assert.doesNotMatch(srv.stdout, NICHT_EINGEHAENGT);
  } finally {
    await srv.stop();
  }
});

test("Boot: ohne PROVISIONING_ENABLED meldet die Warnung die Nummernregistrierung als nicht eingehaengt und nennt den Schalter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starte("false");
  try {
    await srv.warteBis(t, () => NICHT_EINGEHAENGT.test(srv.stdout));
    const warnung = srv.stdout.split("\n").find((zeile) => NICHT_EINGEHAENGT.test(zeile));
    assert.match(warnung, /PROVISIONING_ENABLED/);
    assert.doesNotMatch(srv.stdout, EINGEHAENGT);
  } finally {
    await srv.stop();
  }
});
