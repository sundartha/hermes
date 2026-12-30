import test from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { EL_REGISTRIERUNG_BOOT_SCHLUESSEL, SIP_PASSWORT_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";

const ZEITGRENZE_MS = 120_000;
const EINGEHAENGT = /Nummernregistrierung: eingehaengt/;
const NICHT_EINGEHAENGT = /Nummernregistrierung NICHT eingehaengt/;

const starte = (provisioning) =>
  starteHermesAufTestdatenbank({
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

const HTTP_OK = 200;
const SIP_BENUTZER = "sip-benutzer-erfunden";

const TRUNK_ZUGANG_FAELLE = [
  { fall: "Benutzer und Passwort fehlen", benutzer: "", passwort: "", gemeldet: ["TELNYX_SIP_TRUNK_PASSWORD", "TELNYX_SIP_TRUNK_USERNAME"] },
  { fall: "nur das Passwort fehlt", benutzer: SIP_BENUTZER, passwort: "", gemeldet: ["TELNYX_SIP_TRUNK_PASSWORD"] },
  { fall: "nur der Benutzer fehlt", benutzer: "", passwort: SIP_PASSWORT_BEISPIEL, gemeldet: ["TELNYX_SIP_TRUNK_USERNAME"] },
  { fall: "beide sind gesetzt", benutzer: SIP_BENUTZER, passwort: SIP_PASSWORT_BEISPIEL, gemeldet: [] },
];

for (const { fall, benutzer, passwort, gemeldet } of TRUNK_ZUGANG_FAELLE) {
  test(`Zugangsdaten der Telnyx-Verbindung, ${fall}: Hermes startet und meldet genau die fehlenden Variablen, nie einen Wert`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const srv = await starteHermesAufTestdatenbank({
      env: { TELNYX_SIP_TRUNK_USERNAME: benutzer, TELNYX_SIP_TRUNK_PASSWORD: passwort },
    });
    t.after(() => srv.stop());
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, HTTP_OK);
    const zeilen = srv.stdout.split("\n").filter((zeile) => zeile.includes("TELNYX_SIP_TRUNK_"));
    assert.deepEqual(
      zeilen.map((zeile) => zeile.match(/^\[boot\] Konfig-Warnung: (\w+) ist leer - .*ohne Ausgang/)?.[1] ?? zeile).sort(),
      gemeldet,
    );
    assert.ok(!srv.stdout.includes(SIP_BENUTZER), "der Benutzer steht im Protokoll");
    assert.ok(!srv.stdout.includes(SIP_PASSWORT_BEISPIEL), "das Passwort steht im Protokoll");
  });
}
