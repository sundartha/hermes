import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });
const ROUTE = "src/anrufe/routen/api-read.ts";
const ABBRUCH_ROUTE = "src/anrufe/routen/api-calls.ts";
const TELEFONIE = "src/anrufe/webhook-idempotenz.ts";
const ANBIETER = "src/elevenlabs/probe-abschluss.js";
const EINGANG = "src/anrufe/anruf-abschluss.ts";
const STATUSWEG = "src/anrufe/routen/voice.ts";
const LEBENSLAUF = "src/anrufe/call-lifecycle.ts";
const HERKUNFT = '"../anrufe/anruf-abschluss.ts"';

const meldungenDerRegel = (ergebnis, regel) =>
  ergebnis.messages.filter((meldung) => meldung.ruleId === "hermes/wort-nur-in" && meldung.message.startsWith(`${regel}:`));

async function meldungen(datei, quelltext, regel = "ende-ohne-abrechnung") {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  assert.deepEqual(ergebnis.messages.filter((meldung) => meldung.fatal), []);
  return meldungenDerRegel(ergebnis, regel);
}

async function istRot(quelltext, anzahl = 1) {
  for (const datei of [ROUTE, ABBRUCH_ROUTE, TELEFONIE, ANBIETER, STATUSWEG, LEBENSLAUF]) {
    const gefunden = await meldungen(datei, quelltext);
    assert.equal(gefunden.length, anzahl, `${datei}: ${quelltext}`);
    assert.match(gefunden[0].message, /^ende-ohne-abrechnung: .*beendeAnruf.*src\/anrufe\/anruf-abschluss\.ts/);
  }
}

async function istErlaubt(quelltext, dateien) {
  for (const datei of dateien) assert.deepEqual(await meldungen(datei, quelltext), [], `${datei}: ${quelltext}`);
}

test("ende-ohne-abrechnung: ein Import samt Aufruf ist rot", async () => {
  await istRot(`import { beendeOhneAbrechnung } from ${HERKUNFT};\nexport const a = (call) => beendeOhneAbrechnung(call, {}, {});\n`, 3);
});

test("ende-ohne-abrechnung: eine Umbenennung beim Import ist rot", async () => {
  await istRot(`import { beendeOhneAbrechnung as schliesse } from ${HERKUNFT};\nexport const a = (call) => schliesse(call, {}, {});\n`);
});

test("ende-ohne-abrechnung: ein Weiterreichen der Ausfuhr ist rot", async () => {
  await istRot(`export { beendeOhneAbrechnung as schliesse } from ${HERKUNFT};\n`);
});

test("ende-ohne-abrechnung: ein Zugriff ueber den Namensraum ist rot", async () => {
  await istRot(`import * as abschluss from ${HERKUNFT};\nexport const a = (call) => abschluss.beendeOhneAbrechnung(call, {}, {});\n`);
});

test("ende-ohne-abrechnung: ein Zugriff in Klammerschreibweise ist rot", async () => {
  await istRot(`import * as abschluss from ${HERKUNFT};\nexport const a = abschluss["beendeOhneAbrechnung"];\n`);
});

test("ende-ohne-abrechnung: eine Umbenennung beim dynamischen Import ist rot", async () => {
  await istRot(`export const a = async () => {\n  const { beendeOhneAbrechnung: schliesse } = await import(${HERKUNFT});\n  return schliesse;\n};\n`);
});

test("ende-ohne-abrechnung: auch Statusweg und Lebenslauf duerfen die Ausfuhr nicht mehr benutzen", async () => {
  for (const datei of [STATUSWEG, LEBENSLAUF]) {
    const gefunden = await meldungen(datei, `export { beendeOhneAbrechnung } from ${HERKUNFT};\n`);
    assert.notEqual(gefunden.length, 0, `${datei} soll beendeOhneAbrechnung nicht mehr nennen duerfen`);
  }
});

test("ende-ohne-abrechnung: der Eingang darf die Ausfuhr festlegen", async () => {
  await istErlaubt("export async function beendeOhneAbrechnung(): Promise<void> {}\n", [EINGANG]);
});

test("anrufabschluss: Abbruchroute und Lebenslauf rufen den Abschluss nicht mehr selbst auf", async () => {
  for (const datei of [ABBRUCH_ROUTE, LEBENSLAUF]) {
    const gefunden = await meldungen(datei, "export const a = (wege) => wege.terminateAndBillCall({});\n", "anrufabschluss");
    assert.equal(gefunden.length, 1, datei);
  }
});

test("ende-ohne-abrechnung: src benutzt die Ausfuhr nur an den erlaubten Stellen", async () => {
  const ergebnisse = await eslint.lintFiles(["src/{app,server}.js", "src/routes/*.{js,ts}", "src/anrufe/routen/*.{js,ts}", "src/mcp/routen/*.{js,ts}", "src/telephony/*.{js,ts}", "src/elevenlabs/*.{js,ts}"]);
  const treffer = ergebnisse.flatMap((ergebnis) =>
    ["ende-ohne-abrechnung", "anrufabschluss"]
      .flatMap((regel) => meldungenDerRegel(ergebnis, regel))
      .map((meldung) => `${ergebnis.filePath}:${meldung.line}`),
  );
  assert.deepEqual(treffer, []);
});
