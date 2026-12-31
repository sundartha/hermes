import test from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { SIP_PASSWORT_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const SIP_BENUTZER = "sip-benutzer-erfunden";

const TRUNK_ZUGANG_FAELLE = [
  { fall: "nur das Passwort fehlt", benutzer: SIP_BENUTZER, passwort: "", gemeldet: ["TELNYX_SIP_TRUNK_PASSWORD"] },
  { fall: "nur der Benutzer fehlt", benutzer: "", passwort: SIP_PASSWORT_BEISPIEL, gemeldet: ["TELNYX_SIP_TRUNK_USERNAME"] },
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
