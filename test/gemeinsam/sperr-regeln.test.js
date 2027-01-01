import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });
const FEHLER = 2;

const wortsperre = (name) => (meldung) => meldung.ruleId === "hermes/wort-nur-in" && meldung.message.startsWith(`${name}:`);
const centSperre = (meldung) => meldung.ruleId === "no-restricted-syntax" && meldung.message.startsWith("Cent-Stände");
const eingabeSperre = (meldung) => meldung.ruleId === "hermes/eingabe-nur-mit-schema";

const OVERRIDE_SCHREIBEN = [
  "{ conversation_config_override: {} }",
  '{ "conversation_config_override": {} }',
  "(conversation_config_override) => ({ conversation_config_override })",
].map((ausdruck) => ["den ersten Satz des Sprachagenten überschreiben", wortsperre("el-override-schreiben"), ausdruck]);

const BELEGABRUF = [["Telnyx-Kostenbelege abrufen", wortsperre("telnyx-belegabruf"), '"/v2/detail_records"']];

const HANDPRUEFUNG = [["Webhook-Nutzlast von Hand statt mit Schema prüfen", eingabeSperre, '(wert) => typeof wert === "string"']];

const VERBOTEN = {
  "src/probe-regeln.js": [
    ["Offenlegung am Anrufstart vorbei lesen", wortsperre("offenlegung-lesen"), "(locale) => locale.disclosure(null)"],
    ["Offenlegung am Anrufstart vorbei lesen", wortsperre("offenlegung-lesen"), "(disclosure) => disclosure(null)"],
    ["ersten Satz am Anrufstart vorbei schreiben", wortsperre("eroeffnung-schreiben"), '{ first_message: "Hallo" }'],
    ["ersten Satz am Anrufstart vorbei schreiben", wortsperre("eroeffnung-schreiben"), '{ opening_line: "Hallo" }'],
    ["Platzhalter des ersten Satzes selbst setzen", wortsperre("eroeffnung-platzhalter"), '"{{eroeffnung}}"'],
    ["Platzhalter des ersten Satzes selbst setzen", wortsperre("eroeffnung-platzhalter"), '"{{ opening_line }}"'],
    ...OVERRIDE_SCHREIBEN,
    ["Gespräche aufnehmen", wortsperre("keine-aufnahme"), "() => recordingUrl()"],
    ["Sprachkosten am Kostenbuch vorbei buchen", wortsperre("sprachkosten-buchen"), "() => addVoiceUsageCostCents()"],
    ["Anruf am einen Eingang vorbei starten", wortsperre("anruf-starten"), "() => originateCall()"],
    ["stillgelegten Wahlweg nutzen", wortsperre("tote-wahlwege"), "() => originateViaCallControl()"],
    ...BELEGABRUF,
  ],
  "src/telephony/adapters/telnyx/voice.ts": BELEGABRUF,
  "src/elevenlabs/convai.ts": OVERRIDE_SCHREIBEN,
  "src/store/probe-regeln.js": [
    ["Cent-Stand direkt setzen", centSperre, "(t) => { t.costCents = 1; }"],
    ["Cent-Stand direkt hochzählen", centSperre, "(t) => { t.costCents++; }"],
  ],
  "src/billing/webhook.ts": HANDPRUEFUNG,
  "src/elevenlabs/inbound-initiation.ts": HANDPRUEFUNG,
  "src/telephony/adapters/telnyx/webhook-events.ts": HANDPRUEFUNG,
};

for (const [datei, faelle] of Object.entries(VERBOTEN)) {
  let lauf;
  const meldungenDerDatei = () => {
    const quelltext = faelle.map(([, , ausdruck], stelle) => `export const probe${stelle} = ${ausdruck};\n`).join("");
    lauf ??= eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
    return lauf;
  };

  for (const [stelle, [verbot, gehoertZurSperre, ausdruck]] of faelle.entries()) {
    test(`Lint verbietet in ${datei}: ${verbot} (${ausdruck})`, async () => {
      const [{ messages }] = await meldungenDerDatei();
      const aufDerZeile = messages.filter((meldung) => meldung.line === stelle + 1);
      const treffer = aufDerZeile.filter(gehoertZurSperre);
      assert.deepEqual(
        treffer.map((meldung) => meldung.severity),
        [FEHLER],
        `Erwartet genau einen Fehler der Sperre, ESLint meldet auf der Zeile: ${JSON.stringify(aufDerZeile.map(({ ruleId, message }) => [ruleId, message]))}`,
      );
    });
  }
}
