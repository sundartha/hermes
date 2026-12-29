import assert from "node:assert/strict";
import { test } from "node:test";

import { folgeDerLeitungsmeldung } from "../../src/anrufe/elevenlabs-waehlt.ts";
import { CALL_CONTROL_EREIGNIS } from "../../src/telephony/registry.ts";

const { ANGELEGT, ABGEHOBEN, AUFGELEGT } = CALL_CONTROL_EREIGNIS;

const TABELLE = [
  { anruf: "laeuft", elevenLabsWaehlt: true, ereignis: ANGELEGT, folge: "verarbeiten" },
  { anruf: "laeuft", elevenLabsWaehlt: true, ereignis: ABGEHOBEN, folge: "verarbeiten" },
  { anruf: "laeuft", elevenLabsWaehlt: true, ereignis: AUFGELEGT, folge: "verarbeiten" },
  { anruf: "laeuft", elevenLabsWaehlt: false, ereignis: ANGELEGT, folge: "verarbeiten" },
  { anruf: "laeuft", elevenLabsWaehlt: false, ereignis: ABGEHOBEN, folge: "verarbeiten" },
  { anruf: "laeuft", elevenLabsWaehlt: false, ereignis: AUFGELEGT, folge: "verarbeiten" },
  { anruf: "beendet", elevenLabsWaehlt: true, ereignis: ANGELEGT, folge: "auflegen" },
  { anruf: "beendet", elevenLabsWaehlt: true, ereignis: ABGEHOBEN, folge: "auflegen" },
  { anruf: "beendet", elevenLabsWaehlt: true, ereignis: AUFGELEGT, folge: "auflegen-erledigt" },
  { anruf: "beendet", elevenLabsWaehlt: false, ereignis: ANGELEGT, folge: "auflegen" },
  { anruf: "beendet", elevenLabsWaehlt: false, ereignis: ABGEHOBEN, folge: "auflegen" },
  { anruf: "beendet", elevenLabsWaehlt: false, ereignis: AUFGELEGT, folge: "auflegen-erledigt" },
  { anruf: "unbekannt", elevenLabsWaehlt: true, ereignis: ANGELEGT, folge: "auflegen" },
  { anruf: "unbekannt", elevenLabsWaehlt: true, ereignis: ABGEHOBEN, folge: "auflegen" },
  { anruf: "unbekannt", elevenLabsWaehlt: true, ereignis: AUFGELEGT, folge: "uebergehen" },
  { anruf: "unbekannt", elevenLabsWaehlt: false, ereignis: ANGELEGT, folge: "uebergehen" },
  { anruf: "unbekannt", elevenLabsWaehlt: false, ereignis: ABGEHOBEN, folge: "uebergehen" },
  { anruf: "unbekannt", elevenLabsWaehlt: false, ereignis: AUFGELEGT, folge: "uebergehen" },
];

for (const { anruf, elevenLabsWaehlt, ereignis, folge } of TABELLE)
  test(`Meldet Telnyx die Leitung als ${ereignis}, der Anruf ist bei Hermes „${anruf}“, und wählt neue Anrufe ${elevenLabsWaehlt ? "ElevenLabs" : "Hermes selbst"}, ist die Folge „${folge}“`, () => {
    assert.equal(folgeDerLeitungsmeldung({ anruf, elevenLabsWaehlt, ereignis }), folge);
  });
