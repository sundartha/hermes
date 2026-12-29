import assert from "node:assert/strict";
import { test } from "node:test";

import { ausgangsTrunkKoerper } from "../../src/nummern/eingang.ts";

const AUSGANG = {
  outbound_trunk_config: {
    address: "sip.telnyx.com",
    transport: "tcp",
    media_encryption: "disabled",
    enabled_codecs: ["PCMU/8000"],
    credentials: { username: "u", password: "p" },
  },
};

const FAELLE = [
  { fall: "Benutzer und Passwort gesetzt", benutzer: "u", passwort: "p", erwartet: AUSGANG },
  { fall: "Benutzer leer", benutzer: "", passwort: "p", erwartet: {} },
  { fall: "Passwort leer", benutzer: "u", passwort: "", erwartet: {} },
  { fall: "beide nicht angegeben", benutzer: undefined, passwort: undefined, erwartet: {} },
];

for (const { fall, benutzer, passwort, erwartet } of FAELLE) {
  test(`Eine Nummer bekommt bei ElevenLabs nur mit vollständigen Zugangsdaten einen Ausgang, nie einen halben: ${fall}`, () => {
    assert.deepEqual(ausgangsTrunkKoerper({ benutzer, passwort }), erwartet);
  });
}
