import assert from "node:assert/strict";
import test from "node:test";

import { providerVoicemailMessage } from "../../src/begriffe/anrufstart.ts";
import { consultAllowedForCall } from "../../src/consult/gate.ts";
import { LOCALES, SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { enthaeltBisAufErstenBuchstaben } from "../gemeinsam/erster-buchstabe.mjs";

import { pinCallMitZeile, sendeAnrufstart } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";

const { makeElevenLabsOutbound } = elevenlabsOutbound();

const OWNER_NAME = "Pin Testowner";

const BAUSTEIN_LAENGE = 20;
const ANGEHAENGTE_FRAGE = "Wie sieht es damit aus?";

function englishBausteine() {
  const disclosure = LOCALES.en.disclosure(OWNER_NAME);
  const voicemailBodyText = LOCALES.en.voicemailBody("x");
  const voicemailBodyAnfang = voicemailBodyText.split("x")[0];
  return [
    disclosure.slice(0, BAUSTEIN_LAENGE),
    voicemailBodyAnfang.slice(0, BAUSTEIN_LAENGE),
  ];
}

test("Voicemail-Sprache: bei Anrufsprache de traegt voicemail_line den DEUTSCHEN Text und keinen englischen Baustein", async () => {
  const variablen = await sendeAnrufstart({
    makeElevenLabsOutbound,
    consultAllowedForCall,
    call: { ...pinCallMitZeile(), language: "de" },
  });

  assert.ok(
    variablen.voicemail_line.startsWith(LOCALES.de.disclosure(OWNER_NAME)),
    "voicemail_line muss byte-identisch mit dem deutschen Offenlegungssatz beginnen (Artikel 50 EU AI Act)",
  );
  assert.ok(
    enthaeltBisAufErstenBuchstaben(variablen.voicemail_line, variablen.opening_line),
    "voicemail_line muss dieselbe Grund-Zeile tragen wie opening_line - eine zweite Fassung waere G5",
  );
  assert.ok(
    !variablen.voicemail_line.includes(ANGEHAENGTE_FRAGE),
    "voicemail_line traegt die Zeile des Aufrufers ohne angehaengte Frage",
  );
  for (const baustein of englishBausteine()) {
    assert.ok(
      !variablen.voicemail_line.includes(baustein),
      `voicemail_line enthaelt einen englischen Baustein ("${baustein}") bei Anrufsprache de - genau der Vorfall vom 2026-09-04`,
    );
  }
  assert.ok(
    !variablen.voicemail_line.includes("{{"),
    "voicemail_line darf keinen unaufgeloesten Platzhalter tragen - sonst der 1008-Abbruch",
  );
});

test("Voicemail-Sprache: dieselbe Naht liefert je Sprache einen ANDEREN Text - die drei sind unterscheidbar", () => {
  const openingLine = "Ich rufe wegen einer Terminfrage an.";
  const texte = SUPPORTED_LANGUAGES.map((sprache) =>
    providerVoicemailMessage({ locale: LOCALES[sprache], ownerName: OWNER_NAME, openingLine }),
  );
  assert.equal(
    new Set(texte).size,
    SUPPORTED_LANGUAGES.length,
    "je Sprache muss ein eigener Anrufbeantworter-Text herauskommen, sonst misst Fall 1 nur irgendeinen Text",
  );
});
