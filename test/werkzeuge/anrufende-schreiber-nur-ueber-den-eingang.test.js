import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OUTBOUND = existsSync(resolve(WURZEL, "src/elevenlabs/outbound.ts")) ? "src/elevenlabs/outbound.ts" : "src/elevenlabs/outbound.js";
const eslint = new ESLint({ cwd: WURZEL });
const ROUTEN = ["src/routes/api-read.ts", "src/routes/api-calls.ts", "src/routes/voice.ts"];
const TELEFONIE = ["src/telephony/webhook-idempotenz.ts", "src/telephony/call-lifecycle.ts", "src/telephony/call-finish.ts"];
const ANBIETER = [OUTBOUND, "src/elevenlabs/vorspann-ablauf.ts", "src/elevenlabs/vorspann-ohne-zustand.ts"];
const AUSSERHALB = [...ROUTEN, ...TELEFONIE, ...ANBIETER];
const EINGANG = "src/telephony/anruf-abschluss.ts";
const SPEICHER = ["src/store.js", "src/store/json.js", "src/store/pg.js", "src/store/anrufe.js", "src/store/state-ops.js"];
const SCHREIBER = ["endCallRecord", "setCallEndedAt", "recordProviderCallResult"];

const schreiberMeldungen = (ergebnis) =>
  ergebnis.messages.filter((meldung) => meldung.ruleId === "hermes/wort-nur-in" && meldung.message.startsWith("anrufende-schreiber:"));

async function meldungen(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  assert.deepEqual(ergebnis.messages.filter((meldung) => meldung.fatal), []);
  return schreiberMeldungen(ergebnis);
}

async function istRot(dateien, quelltextZu, anzahl = 1) {
  for (const datei of dateien) {
    for (const name of SCHREIBER) {
      const quelltext = quelltextZu(name);
      const gefunden = await meldungen(datei, quelltext);
      assert.equal(gefunden.length, anzahl, `${datei}: ${quelltext}`);
      assert.match(gefunden[0].message, /^anrufende-schreiber: .*src\/telephony\/anruf-abschluss\.ts/);
    }
  }
}

async function istErlaubt(dateien, quelltextZu) {
  for (const datei of dateien) {
    for (const name of SCHREIBER) {
      const quelltext = quelltextZu(name);
      assert.deepEqual(await meldungen(datei, quelltext), [], `${datei}: ${quelltext}`);
    }
  }
}

const AUFRUF = (name) => `export const a = (store) => store.${name}("c1", {});\n`;

test("anrufende-schreiber: ein Aufruf in einer Route ist rot", async () => {
  await istRot(ROUTEN, AUFRUF);
});

test("anrufende-schreiber: ein Aufruf in der Telefonie ist rot", async () => {
  await istRot(TELEFONIE, AUFRUF);
});

test("anrufende-schreiber: ein Aufruf bei ElevenLabs ist rot", async () => {
  await istRot(ANBIETER, AUFRUF);
});

test("anrufende-schreiber: ein Alias in einer Variablen ist rot", async () => {
  await istRot(AUSSERHALB, (name) => `export const a = (store) => {\n  const schreibe = store.${name};\n  return schreibe;\n};\n`);
});

test("anrufende-schreiber: eine Umbenennung beim Destrukturieren ist rot", async () => {
  await istRot(AUSSERHALB, (name) => `export const a = ({ ${name}: schreibe }) => schreibe;\n`);
});

test("anrufende-schreiber: ein Destrukturieren unter demselben Namen ist rot", async () => {
  await istRot(AUSSERHALB, (name) => `export const a = ({ ${name} }) => 1;\n`, 2);
});

test("anrufende-schreiber: ein Zugriff in Klammerschreibweise ist rot", async () => {
  await istRot(AUSSERHALB, (name) => `export const a = (store) => store["${name}"];\n`);
});

test("anrufende-schreiber: ein Import unter anderem Namen ist rot", async () => {
  await istRot(AUSSERHALB, (name) => `import { ${name} as schreibe } from "../store.js";\nexport const a = schreibe;\n`);
});

test("anrufende-schreiber: ein Typfeld mit dem Namen ist rot", async () => {
  const typDateien = AUSSERHALB.filter((datei) => datei.endsWith(".ts"));
  await istRot(typDateien, (name) => `export interface Speicher {\n  ${name}: (callId: string) => unknown;\n}\n`);
});

test("anrufende-schreiber: der Eingang darf die Schreiber nennen", async () => {
  await istErlaubt([EINGANG], AUFRUF);
});

test("anrufende-schreiber: die Speicherschicht darf die Schreiber nennen", async () => {
  await istErlaubt(SPEICHER, AUFRUF);
});

test("anrufende-schreiber: src nennt die Schreiber nur im Eingang und in der Speicherschicht", async () => {
  const ergebnisse = await eslint.lintFiles([
    "src/{app,server,store}.js",
    "src/routes/*.{js,ts}",
    "src/telephony/*.{js,ts}",
    "src/elevenlabs/*.{js,ts}",
    "src/store/*.{js,ts}",
  ]);
  const treffer = ergebnisse.flatMap((ergebnis) =>
    schreiberMeldungen(ergebnis).map((meldung) => `${ergebnis.filePath}:${meldung.line}`),
  );
  assert.deepEqual(treffer, []);
});
