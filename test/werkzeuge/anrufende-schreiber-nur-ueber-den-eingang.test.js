import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const meldungen = regelMeldungen("hermes/wort-nur-in", "anrufende-schreiber");
const ROUTEN = ["src/anrufe/routen/api-read.ts", "src/anrufe/routen/api-calls.ts", "src/anrufe/routen/voice.ts"];
const TELEFONIE = ["src/anrufe/webhook-idempotenz.ts", "src/anrufe/call-lifecycle.ts", "src/anrufe/call-finish.ts"];
const ANBIETER = ["src/elevenlabs/gespraech-beenden.ts", "src/anrufe/vorspann-ablauf.ts", "src/anrufe/vorspann-ohne-zustand.ts"];
const ANRUFDATEN = ["src/anrufdaten/eingang.ts", "src/anrufdaten/anruf-wege.ts"];
const SPEICHER = ["src/store/eingang.js", "src/store/speicher-aufbau.ts", "src/anrufdaten/anruf-ende.ts"];
const AUSSERHALB = [...ROUTEN, ...TELEFONIE, ...ANBIETER, ...ANRUFDATEN, ...SPEICHER];
const EINGANG = "src/anrufe/anruf-abschluss.ts";
const ANRUFENDE = "src/anrufe/anrufende-sql.ts";
const SCHREIBER = ["endCallRecord", "setCallEndedAt"];

async function istRot(dateien, quelltextZu, anzahl = 1) {
  for (const datei of dateien) {
    for (const name of SCHREIBER) {
      const quelltext = quelltextZu(name);
      const gefunden = await meldungen(datei, quelltext);
      assert.equal(gefunden.length, anzahl, `${datei}: ${quelltext}`);
      assert.match(gefunden[0].message, /^anrufende-schreiber: .*src\/anrufe\/anruf-abschluss\.ts/);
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

test("anrufende-schreiber: ein Aufruf in den Anrufdaten ist rot", async () => {
  await istRot(ANRUFDATEN, AUFRUF);
});

test("anrufende-schreiber: ein Aufruf im Speicher ist rot", async () => {
  await istRot(SPEICHER, AUFRUF);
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
  await istRot(AUSSERHALB, (name) => `import { ${name} as schreibe } from "../store/eingang.js";\nexport const a = schreibe;\n`);
});

test("anrufende-schreiber: ein Typfeld mit dem Namen ist rot", async () => {
  const typDateien = AUSSERHALB.filter((datei) => datei.endsWith(".ts"));
  await istRot(typDateien, (name) => `export interface Speicher {\n  ${name}: (callId: string) => unknown;\n}\n`);
});

test("anrufende-schreiber: der Eingang darf die Schreiber nennen", async () => {
  await istErlaubt([EINGANG], AUFRUF);
});

test("anrufende-schreiber: die Datei mit der Anweisung fuer das Anrufende darf die Schreiber nennen", async () => {
  await istErlaubt([ANRUFENDE], AUFRUF);
});
