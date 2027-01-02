import assert from "node:assert/strict";
import { test } from "node:test";

import { entscheideAus, entscheideEingehendAus, entscheideWartendeAus } from "../../src/anrufe/eingang.ts";

const GRENZEN = { kapazitaet: { telnyx: 10, elevenlabs: 4 }, reserve: { telnyx: 2, elevenlabs: 1 } };

const ueberElevenLabs = (callId, tenantId, richtung) => [
  { callId, tenantId, richtung, anbieter: "elevenlabs" },
  { callId, tenantId, richtung, anbieter: "telnyx" },
];
const wartend = (callId, tenantId) => ({ callId, tenantId, richtung: "wartend", anbieter: "warteschlange" });

const AUSGEHEND = [
  {
    name: "hat der Kunde einen laufenden ausgehenden Anruf, bekommt er einen zweiten, auch wenn der erste bei zwei Anbietern einen Platz belegt",
    belegt: ueberElevenLabs("a1", "kunde", "ausgehend"),
    erwartet: "frei",
  },
  {
    name: "hat der Kunde zwei laufende ausgehende Anrufe, ist er voll",
    belegt: [...ueberElevenLabs("a1", "kunde", "ausgehend"), ...ueberElevenLabs("a2", "kunde", "ausgehend")],
    erwartet: "kunde_voll",
  },
  {
    name: "zwei eingehende Anrufe des Kunden zählen nicht gegen seine ausgehenden",
    belegt: [...ueberElevenLabs("e1", "kunde", "eingehend"), ...ueberElevenLabs("e2", "kunde", "eingehend")],
    erwartet: "frei",
  },
  {
    name: "zwei wartende Anrufe des Kunden zählen nicht gegen seine ausgehenden",
    belegt: [wartend("w1", "kunde"), wartend("w2", "kunde")],
    erwartet: "frei",
  },
  {
    name: "belegen andere Kunden alle ausgehenden Plätze bis auf die Reserve, ist der Anbieter voll",
    belegt: [
      ...ueberElevenLabs("f1", "fremd_1", "ausgehend"),
      ...ueberElevenLabs("f2", "fremd_1", "ausgehend"),
      ...ueberElevenLabs("f3", "fremd_2", "ausgehend"),
    ],
    erwartet: "anbieter_voll",
  },
  {
    name: "sind Kunde und Anbieter zugleich voll, erfährt der Kunde, dass er selbst voll ist",
    belegt: [
      ...ueberElevenLabs("a1", "kunde", "ausgehend"),
      ...ueberElevenLabs("a2", "kunde", "ausgehend"),
      ...ueberElevenLabs("f1", "fremd_1", "ausgehend"),
    ],
    erwartet: "kunde_voll",
  },
];

for (const { name, belegt, erwartet } of AUSGEHEND) {
  test(`Ausgehender Anruf bei höchstens zwei je Kunde: ${name}`, () => {
    assert.equal(entscheideAus(belegt, { tenantId: "kunde", weg: "elevenlabs", hoechstzahlKunde: 2 }, GRENZEN), erwartet);
  });
}

const EINGEHEND = [
  {
    name: "hat der Kunde einen eingehenden, wird der zweite angenommen, auch wenn der erste bei zwei Anbietern einen Platz belegt",
    belegt: ueberElevenLabs("e1", "kunde", "eingehend"),
    erwartet: "frei",
  },
  {
    name: "hat der Kunde zwei eingehende, ist er voll",
    belegt: [...ueberElevenLabs("e1", "kunde", "eingehend"), ...ueberElevenLabs("e2", "kunde", "eingehend")],
    erwartet: "kunde_voll",
  },
  {
    name: "zwei ausgehende Anrufe des Kunden zählen nicht gegen seine eingehenden",
    belegt: [...ueberElevenLabs("a1", "kunde", "ausgehend"), ...ueberElevenLabs("a2", "kunde", "ausgehend")],
    erwartet: "frei",
  },
  {
    name: "zwei eingehende Anrufe eines anderen Kunden zählen nicht mit",
    belegt: [...ueberElevenLabs("f1", "fremd_1", "eingehend"), ...ueberElevenLabs("f2", "fremd_1", "eingehend")],
    erwartet: "frei",
  },
];

for (const { name, belegt, erwartet } of EINGEHEND) {
  test(`Eingehender Anruf: ${name}`, () => {
    assert.equal(entscheideEingehendAus(belegt, { tenantId: "kunde" }), erwartet);
  });
}

const neunFremdeWarten = [
  wartend("f1", "fremd_1"),
  wartend("f2", "fremd_1"),
  wartend("f3", "fremd_2"),
  wartend("f4", "fremd_2"),
  wartend("f5", "fremd_3"),
  wartend("f6", "fremd_3"),
  wartend("f7", "fremd_4"),
  wartend("f8", "fremd_4"),
  wartend("f9", "fremd_5"),
];

const WARTEND = [
  { name: "wartet schon einer des Kunden, darf ein zweiter warten", belegt: [wartend("w1", "kunde")], erwartet: "frei" },
  { name: "warten schon zwei des Kunden, ist er voll", belegt: [wartend("w1", "kunde"), wartend("w2", "kunde")], erwartet: "kunde_voll" },
  { name: "warten neun Anrufe anderer Kunden, darf ein zehnter warten", belegt: neunFremdeWarten, erwartet: "frei" },
  { name: "warten zehn Anrufe anderer Kunden, ist die Schlange voll", belegt: [...neunFremdeWarten, wartend("f10", "fremd_5")], erwartet: "anbieter_voll" },
  {
    name: "zwei laufende Anrufe des Kunden zählen nicht als wartend",
    belegt: [...ueberElevenLabs("a1", "kunde", "ausgehend"), ...ueberElevenLabs("a2", "kunde", "ausgehend")],
    erwartet: "frei",
  },
];

for (const { name, belegt, erwartet } of WARTEND) {
  test(`Wartender Anruf: ${name}`, () => {
    assert.equal(entscheideWartendeAus(belegt, { tenantId: "kunde" }), erwartet);
  });
}
