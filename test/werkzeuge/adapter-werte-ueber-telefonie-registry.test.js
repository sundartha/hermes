import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import * as anrufBegriffe from "../../src/begriffe/anrufe.ts";
import * as anrufFristen from "../../src/telephony/anruf-fristen.ts";
import * as telefonieRegistry from "../../src/telephony/registry.ts";
import { srcImporte } from "../../tools/bausteine.mjs";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const GROSSE_AUSGABE = 268_435_456;
const ADAPTER_ORDNER = "src/telephony/adapters/";
const REGISTRY = "src/telephony/registry.ts";
const NUTZER_DER_ADAPTER_WERTE = ["src/anrufe/routen/voice.ts", "src/boot.js", "src/telephony/webhook-idempotenz.ts"];
const ANRUF_STEUERN_FRIST_8_SEKUNDEN_MS = 8_000;

let graph;

function echterGraph() {
  if (graph !== undefined) return graph;
  const lauf = spawnSync(join(WURZEL, "node_modules/.bin/depcruise"), ["src", "--config", ".dependency-cruiser.cjs", "--output-type", "json"], { cwd: WURZEL, encoding: "utf8", maxBuffer: GROSSE_AUSGABE });
  graph = srcImporte(JSON.parse(lauf.stdout).modules);
  return graph;
}

for (const datei of NUTZER_DER_ADAPTER_WERTE) {
  test(`Importgraph: ${datei} nutzt die Telefonie-Registry und keine Datei unter ${ADAPTER_ORDNER}`, () => {
    const ziele = echterGraph().filter(({ von }) => von === datei).map(({ nach }) => nach);
    assert.deepEqual(ziele.filter((ziel) => ziel.startsWith(ADAPTER_ORDNER)), [], `${datei} darf keinen Adapter direkt importieren`);
    assert.ok(ziele.includes(REGISTRY), `${datei} muss die Adapter-Werte aus ${REGISTRY} holen`);
  });
}

test("Telefonie-Registry: SPEAK_OUTCOME nennt die Ausgänge none, ok und failed", () => {
  assert.deepEqual(telefonieRegistry.SPEAK_OUTCOME, { NONE: "none", OK: "ok", FAILED: "failed" }, "registry.ts muss SPEAK_OUTCOME weiterreichen");
});

test("Telefonie-Registry: TS_HEADER ist der Kopf telnyx-timestamp", () => {
  assert.equal(telefonieRegistry.TS_HEADER, "telnyx-timestamp", "registry.ts muss TS_HEADER weiterreichen");
});

test("Telefonie-Registry: ASSIGNABLE_COST_RECORD_TYPES nennt die sechs zuordenbaren Belegarten ohne inference", () => {
  const belegarten = ["sip-trunking", "call-control", "speech-to-text", "text-to-speech", "recording", "ai-voice-assistant"];
  assert.deepEqual(telefonieRegistry.ASSIGNABLE_COST_RECORD_TYPES, belegarten, "registry.ts muss ASSIGNABLE_COST_RECORD_TYPES weiterreichen");
});

test("Telefonie-Registry: escapeXml ersetzt die fünf XML-Sonderzeichen", () => {
  assert.equal(typeof telefonieRegistry.escapeXml, "function", "registry.ts muss escapeXml weiterreichen");
  assert.equal(telefonieRegistry.escapeXml(`<a b="c">d & 'e'</a>`), "&lt;a b=&quot;c&quot;&gt;d &amp; &apos;e&apos;&lt;/a&gt;");
});

test("Anruf-Steuerfrist: 8 Sekunden, lesbar aus den Begriffen und weiter aus anruf-fristen.ts", () => {
  assert.equal(anrufBegriffe.ANRUF_STEUERN_FRIST_MS, ANRUF_STEUERN_FRIST_8_SEKUNDEN_MS, "src/begriffe/anrufe.ts muss ANRUF_STEUERN_FRIST_MS führen");
  assert.equal(anrufFristen.ANRUF_STEUERN_FRIST_MS, ANRUF_STEUERN_FRIST_8_SEKUNDEN_MS, "anruf-fristen.ts muss ANRUF_STEUERN_FRIST_MS weiterreichen");
});
