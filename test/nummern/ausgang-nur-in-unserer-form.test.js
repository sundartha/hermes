import assert from "node:assert/strict";
import { test } from "node:test";

import { traegtAusgang } from "../../src/nummern/eingang.ts";

const AUSGANG = {
  address: "sip.telnyx.com",
  transport: "tcp",
  media_encryption: "disabled",
  enabled_codecs: ["PCMU/8000"],
  has_auth_credentials: true,
  username: "u",
};

const FAELLE = [
  { fall: "alles passt", ausgang: AUSGANG, benutzer: "u", erwartet: true },
  { fall: "Hermes hat selbst keine Zugangsdaten", ausgang: AUSGANG, benutzer: "", erwartet: true },
  { fall: "ein anderer Benutzer", ausgang: AUSGANG, benutzer: "neu", erwartet: false },
  { fall: "ElevenLabs nennt den Benutzer als null", ausgang: { ...AUSGANG, username: null }, benutzer: "u", erwartet: true },
  { fall: "ElevenLabs nennt keinen Benutzer", ausgang: { ...AUSGANG, username: undefined }, benutzer: "u", erwartet: true },
  { fall: "andere Verschlüsselung", ausgang: { ...AUSGANG, media_encryption: "allowed" }, benutzer: "u", erwartet: true },
  { fall: "ohne hinterlegte Zugangsdaten", ausgang: { ...AUSGANG, has_auth_credentials: false }, benutzer: "u", erwartet: false },
  { fall: "anderer Transport", ausgang: { ...AUSGANG, transport: "auto" }, benutzer: "u", erwartet: false },
  { fall: "ein weiterer Codec", ausgang: { ...AUSGANG, enabled_codecs: ["PCMU/8000", "G722/8000"] }, benutzer: "u", erwartet: false },
  { fall: "ohne Angabe der Codecs", ausgang: { ...AUSGANG, enabled_codecs: undefined }, benutzer: "u", erwartet: false },
  { fall: "andere Adresse", ausgang: { ...AUSGANG, address: "sip.example.com" }, benutzer: "u", erwartet: false },
  { fall: "Ausgang null", ausgang: null, benutzer: "u", erwartet: false },
  { fall: "Ausgang fehlt", ausgang: undefined, benutzer: "u", erwartet: false },
  { fall: "Ausgang leer", ausgang: {}, benutzer: "u", erwartet: false },
  { fall: "Ausgang null, Hermes ohne Zugangsdaten", ausgang: null, benutzer: "", erwartet: false },
  { fall: "Ausgang fehlt, Hermes ohne Zugangsdaten", ausgang: undefined, benutzer: "", erwartet: false },
  { fall: "Ausgang leer, Hermes ohne Zugangsdaten", ausgang: {}, benutzer: "", erwartet: false },
];

for (const { fall, ausgang, benutzer, erwartet } of FAELLE) {
  test(`Eine Nummer gilt ${erwartet ? "als" : "nicht als"} mit Ausgang über unsere Telnyx-Verbindung: ${fall}`, () => {
    assert.equal(traegtAusgang({ registrierung: { outbound_trunk: ausgang }, benutzer }), erwartet);
  });
}

test("Eine bei ElevenLabs nicht gefundene Nummer gilt als ohne Ausgang", () => {
  assert.equal(traegtAusgang({ registrierung: null, benutzer: "u" }), false);
});
