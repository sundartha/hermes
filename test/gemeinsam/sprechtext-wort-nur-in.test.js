import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OUTBOUND = existsSync(resolve(WURZEL, "src/elevenlabs/outbound.ts")) ? "src/elevenlabs/outbound.ts" : "src/elevenlabs/outbound.js";
const eslint = new ESLint({ cwd: WURZEL });

const TTS_AUFRUF = "hermes-tts-aufruf";
const ANBIETERPFAD = "tts-anbieterpfad";
const OVERRIDE = "el-override-schreiben";
const NAMEN = [TTS_AUFRUF, ANBIETERPFAD, OVERRIDE];
const FREMDE_DATEI = "src/probe-sprechtext.js";

function sprechtextMeldungen(ergebnis) {
  assert.equal(ergebnis.fatalErrorCount, 0, ergebnis.filePath);
  return ergebnis.messages
    .filter((meldung) => meldung.ruleId === "hermes/wort-nur-in" && NAMEN.some((name) => meldung.message.startsWith(`${name}:`)))
    .map((meldung) => meldung.message);
}

async function meldungen(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return sprechtextMeldungen(ergebnis);
}

async function erwarteRot(name, datei, quellen) {
  for (const quelltext of quellen) {
    const gefunden = await meldungen(datei, quelltext);
    assert.ok(gefunden.length > 0, `${datei} bleibt grün: ${quelltext}`);
    for (const meldung of gefunden) {
      assert.ok(meldung.startsWith(`${name}: `), meldung);
      assert.match(meldung, /src\/elevenlabs\/sprechtext\.ts/);
    }
  }
}

async function erwarteGruen(datei, quellen) {
  for (const quelltext of quellen) {
    assert.deepEqual(await meldungen(datei, quelltext), [], `${datei}: ${quelltext}`);
  }
}

const AUFRUFE = [
  'import { synthesizeSpeechStream } from "./tts/synth.ts";\nexport const a = synthesizeSpeechStream;\n',
  'import { synthesizeSpeechStream as sprich } from "./tts/synth.ts";\nexport const a = sprich;\n',
  'export { synthesizeSpeechStream } from "./tts/synth.ts";\n',
  'export const a = (synthesizeSpeechStream) => synthesizeSpeechStream("Hallo");\n',
  'export const a = (synth) => synth.synthesizeSpeechStream("Hallo");\n',
  'export const a = (synth) => synth["synthesizeSpeechStream"]("Hallo");\n',
];

const PFADE = [
  'export const a = "/v1/text-to-speech/";\n',
  'export const a = "https://api.elevenlabs.io/v1/text-to-speech/stimme";\n',
  "export const a = (basis, stimme) => `${basis}/v1/text-to-speech/${stimme}`;\n",
  "export const a = (stimme) => `${stimme}/v1/text-to-speech`;\n",
];

const OVERRIDE_GESCHRIEBEN = [
  "export const a = { conversation_config_override: {} };\n",
  'export const a = { "conversation_config_override": {} };\n',
  "export const a = (conversation_config_override) => ({ conversation_config_override });\n",
];

test("hermes-tts-aufruf: Import, Weitergabe und Aufruf außerhalb von src/tts sind rot", async () => {
  await erwarteRot(TTS_AUFRUF, FREMDE_DATEI, AUFRUFE);
});

test("hermes-tts-aufruf: eine Nachbardatei in src/tts oder src/elevenlabs ist rot", async () => {
  await erwarteRot(TTS_AUFRUF, "src/tts/probe-sprechtext.js", AUFRUFE);
  await erwarteRot(TTS_AUFRUF, OUTBOUND, AUFRUFE);
});

test("hermes-tts-aufruf: in synth.ts und directive-synth.ts grün", async () => {
  await erwarteGruen("src/tts/synth.ts", AUFRUFE);
  await erwarteGruen("src/tts/directive-synth.ts", AUFRUFE);
});

test("hermes-tts-aufruf: andere Namen und Fließtext bleiben grün", async () => {
  await erwarteGruen(FREMDE_DATEI, [
    'export const a = (synthesizeSpeechStreamProbe) => synthesizeSpeechStreamProbe("Hallo");\n',
    'export const a = (meinSynthesizeSpeechStream) => meinSynthesizeSpeechStream("Hallo");\n',
    'export const a = "synthesizeSpeechStream ist fehlgeschlagen";\n',
  ]);
});

test("tts-anbieterpfad: Anbieterpfad als Text oder Template-Teil ist rot", async () => {
  await erwarteRot(ANBIETERPFAD, FREMDE_DATEI, PFADE);
});

test("tts-anbieterpfad: auch directive-synth.ts darf den Pfad nicht nennen", async () => {
  await erwarteRot(ANBIETERPFAD, "src/tts/directive-synth.ts", PFADE);
});

test("tts-anbieterpfad: in synth.ts grün", async () => {
  await erwarteGruen("src/tts/synth.ts", PFADE);
});

test("tts-anbieterpfad: der Belegtyp ohne v1 und andere Pfade bleiben grün", async () => {
  await erwarteGruen(FREMDE_DATEI, [
    'export const a = "text-to-speech";\n',
    'export const a = ["speech-to-text", "text-to-speech"];\n',
    'export const a = "/v1/speech-to-text";\n',
    'export const a = "/v2/text-to-speech/";\n',
  ]);
});

test("el-override-schreiben: der Schlüssel in einem Objekt ist rot", async () => {
  await erwarteRot(OVERRIDE, FREMDE_DATEI, OVERRIDE_GESCHRIEBEN);
});

test("el-override-schreiben: eine Nachbardatei in src/elevenlabs ist rot", async () => {
  await erwarteRot(OVERRIDE, "src/elevenlabs/convai.ts", OVERRIDE_GESCHRIEBEN);
});

test("el-override-schreiben: in outbound.js, inbound-initiation.js und wirksame-stimme.ts grün", async () => {
  await erwarteGruen(OUTBOUND, OVERRIDE_GESCHRIEBEN);
  await erwarteGruen("src/elevenlabs/inbound-initiation.ts", OVERRIDE_GESCHRIEBEN);
  await erwarteGruen("src/elevenlabs/wirksame-stimme.ts", OVERRIDE_GESCHRIEBEN);
});

test("el-override-schreiben: Lesen und ähnliche Namen bleiben überall grün", async () => {
  await erwarteGruen(FREMDE_DATEI, [
    "export const a = (antwort) => antwort.conversation_config_override;\n",
    "export const a = (antwort) => antwort?.conversation_config_override?.agent;\n",
    'export const a = (lies, antwort) => lies(antwort, "conversation_config_override");\n',
    "export const a = { conversation_config_override_erlaubnisse: {} };\n",
  ]);
});

test("der Bestand unter src meldet in den erlaubten und den lesenden Dateien keinen der drei Namen", async () => {
  const dateien = [
    "src/tts/synth.ts",
    "src/tts/directive-synth.ts",
    OUTBOUND,
    "src/elevenlabs/inbound-initiation.ts",
    "src/elevenlabs/wirksame-stimme.ts",
    "src/elevenlabs/convai.ts",
    "src/elevenlabs/anrufstart-messung.ts",
    "src/billing/cost-ledger-map.ts",
    "src/billing/kostenarten.ts",
    "src/telephony/adapters/telnyx/voice.js",
  ];
  const ergebnisse = await eslint.lintFiles(dateien);
  assert.equal(ergebnisse.length, dateien.length);
  assert.deepEqual(ergebnisse.flatMap(sprechtextMeldungen), []);
});
