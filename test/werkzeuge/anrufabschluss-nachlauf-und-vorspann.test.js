import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OUTBOUND = existsSync(resolve(WURZEL, "src/elevenlabs/outbound.ts")) ? "src/elevenlabs/outbound.ts" : "src/elevenlabs/outbound.js";
const eslint = new ESLint({ cwd: WURZEL });

const SELBST_ABSCHLIESSEN = [
  "export const abschluss = (deps) => deps.terminateAndBillCall({});\n",
  "export const abschluss = ({ terminateAndBillCall: raeumeAb }) => raeumeAb({});\n",
];

async function istSelbstAbschliessenRot(datei) {
  for (const quelltext of SELBST_ABSCHLIESSEN) {
    const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
    const abschlussMeldungen = ergebnis.messages.filter(
      (meldung) => meldung.ruleId === "hermes/wort-nur-in" && meldung.message.startsWith("anrufabschluss:"),
    );
    assert.equal(abschlussMeldungen.length, 1, `${datei}: ${quelltext}`);
  }
}

test("anrufabschluss: der Nachlauf der Anbieter-Abfrage schliesst keinen Anruf selbst ab", async () => {
  await istSelbstAbschliessenRot(OUTBOUND);
});

test("anrufabschluss: der Vorspann-Ablauf schliesst keinen Anruf selbst ab", async () => {
  await istSelbstAbschliessenRot("src/elevenlabs/vorspann-ablauf.ts");
});

test("anrufabschluss: der Vorspann ohne Zustand schliesst keinen Anruf selbst ab", async () => {
  await istSelbstAbschliessenRot("src/elevenlabs/vorspann-ohne-zustand.ts");
});
