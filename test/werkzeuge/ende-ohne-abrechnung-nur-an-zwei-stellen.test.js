import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const meldungen = regelMeldungen("hermes/wort-nur-in", "ende-ohne-abrechnung");
const abschlussMeldungen = regelMeldungen("hermes/wort-nur-in", "anrufabschluss");
const ROUTE = "src/anrufe/routen/api-read.ts";
const ABBRUCH_ROUTE = "src/anrufe/routen/api-calls.ts";
const TELEFONIE = "src/anrufe/webhook-idempotenz.ts";
const ANBIETER = "src/elevenlabs/probe-abschluss.js";
const EINGANG = "src/anrufe/anruf-abschluss.ts";
const STATUSWEG = "src/anrufe/routen/voice.ts";
const LEBENSLAUF = "src/anrufe/call-lifecycle.ts";
const HERKUNFT = '"../anrufe/anruf-abschluss.ts"';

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
    const gefunden = await abschlussMeldungen(datei, "export const a = (wege) => wege.terminateAndBillCall({});\n");
    assert.equal(gefunden.length, 1, datei);
  }
});
