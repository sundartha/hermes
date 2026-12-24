import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });
const ROUTE = "src/anrufe/routen/api-read.ts";
const TELEFONIE = "src/anrufe/webhook-idempotenz.ts";
const ANBIETER = "src/elevenlabs/probe-abschluss.js";
const EINGANG = "src/anrufe/anruf-abschluss.ts";
const DEFINITION = "src/anrufe/call-termination.ts";
const HERKUNFT = '"../anrufe/call-termination.ts"';

const abschlussMeldungen = (ergebnis) =>
  ergebnis.messages.filter((meldung) => meldung.ruleId === "hermes/wort-nur-in" && meldung.message.startsWith("anrufabschluss:"));

async function meldungen(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  assert.deepEqual(ergebnis.messages.filter((meldung) => meldung.fatal), []);
  return abschlussMeldungen(ergebnis);
}

async function istRot(quelltext, anzahl = 1) {
  for (const datei of [ROUTE, TELEFONIE, ANBIETER]) {
    const gefunden = await meldungen(datei, quelltext);
    assert.equal(gefunden.length, anzahl, `${datei}: ${quelltext}`);
    assert.match(gefunden[0].message, /^anrufabschluss: .*beendeAnruf.*src\/anrufe\/anruf-abschluss\.ts/);
  }
}

async function istErlaubt(quelltext, dateien = [ROUTE, TELEFONIE]) {
  for (const datei of dateien) assert.deepEqual(await meldungen(datei, quelltext), [], `${datei}: ${quelltext}`);
}

test("anrufabschluss: ein Aufruf am hineingereichten Objekt ist rot", async () => {
  await istRot("export const a = (wege) => wege.terminateAndBillCall({});\n");
});

test("anrufabschluss: ein Aufruf des durchgereichten Namens ist rot", async () => {
  await istRot("export const a = ({ terminateAndBillCall }) => terminateAndBillCall({});\n");
});

test("anrufabschluss: eine Umbenennung beim Import ist rot", async () => {
  await istRot(`import { terminateAndBillCall as abwickeln } from ${HERKUNFT};\nexport const a = () => abwickeln({});\n`);
});

test("anrufabschluss: eine Umbenennung beim Weiterreichen der Ausfuhr ist rot", async () => {
  await istRot(`export { terminateAndBillCall as abwickeln } from ${HERKUNFT};\n`);
});

test("anrufabschluss: eine Umbenennung beim Destrukturieren ist rot", async () => {
  await istRot("export const a = ({ terminateAndBillCall: abwickeln }) => abwickeln({});\n");
});

test("anrufabschluss: eine Umbenennung beim Destrukturieren mit Vorgabewert ist rot", async () => {
  await istRot("export const a = ({ terminateAndBillCall: abwickeln = null }) => abwickeln({});\n");
});

test("anrufabschluss: eine Umbenennung beim Destrukturieren ueber Zeichenkette ist rot", async () => {
  await istRot('export const a = ({ "terminateAndBillCall": abwickeln }) => abwickeln({});\n');
});

test("anrufabschluss: ein Alias in einer Variablen ist rot", async () => {
  await istRot("export const a = (wege) => {\n  const abwickeln = wege.terminateAndBillCall;\n  return abwickeln({});\n};\n");
});

test("anrufabschluss: ein Alias unter anderem Schluessel ist rot", async () => {
  await istRot("export const a = (wege) => ({ abwickeln: wege.terminateAndBillCall });\n");
});

test("anrufabschluss: ein Alias als Argument ist rot", async () => {
  await istRot("export const a = (wege, starte) => starte(wege.terminateAndBillCall);\n");
});

test("anrufabschluss: ein Aufruf ueber call ist rot", async () => {
  await istRot("export const a = (wege) => wege.terminateAndBillCall.call(null, {});\n");
});

test("anrufabschluss: ein Aufruf in Klammerschreibweise ist rot", async () => {
  await istRot('export const a = (wege) => wege["terminateAndBillCall"]({});\n');
});

test("anrufabschluss: ein Aufruf in Klammerschreibweise mit Vorlagentext ist rot", async () => {
  await istRot("export const a = (wege) => wege[`terminateAndBillCall`]({});\n");
});

test("anrufabschluss: unter gleichem Schluessel einen fremden Namen durchzureichen ist rot, wenn er der Abschluss ist", async () => {
  await istRot("export const a = ({ terminateAndBillCall }) => ({ ersatz: terminateAndBillCall });\n");
});

test("anrufabschluss: ein Zugriff auf eine Eigenschaft des Abschlusses unter gleichem Schluessel ist rot", async () => {
  await istRot("export const a = ({ terminateAndBillCall }) => ({ terminateAndBillCall: terminateAndBillCall.bind });\n");
});

test("anrufabschluss: der Abschluss als Vorgabewert einer Umbenennung ist doppelt rot", async () => {
  await istRot("export const a = ({ terminateAndBillCall: abwickeln = terminateAndBillCall }) => abwickeln({});\n", 2);
});

test("anrufabschluss: der umgestellte Statusweg ruft nicht mehr selbst auf", async () => {
  const gefunden = await meldungen("src/anrufe/routen/voice.ts", "export const a = (wege) => wege.terminateAndBillCall({});\n");
  assert.equal(gefunden.length, 1);
});

test("anrufabschluss: Durchreichen aus dem Import unter demselben Namen bleibt erlaubt", async () => {
  await istErlaubt(`import { terminateAndBillCall } from ${HERKUNFT};\nexport const a = (beende) => beende({ terminateAndBillCall });\n`);
});

test("anrufabschluss: Durchreichen aus den Abhaengigkeiten unter demselben Namen bleibt erlaubt", async () => {
  await istErlaubt("export const a = (wege, beende) => beende({ terminateAndBillCall: wege.terminateAndBillCall });\n");
});

test("anrufabschluss: Destrukturieren unter demselben Namen bleibt erlaubt", async () => {
  await istErlaubt("export const a = ({ terminateAndBillCall }, beende) => beende({ terminateAndBillCall });\n");
});

test("anrufabschluss: Destrukturieren unter demselben Namen mit Vorgabewert bleibt erlaubt", async () => {
  await istErlaubt("export const a = ({ terminateAndBillCall = null }, beende) => beende({ terminateAndBillCall });\n");
});

test("anrufabschluss: Weiterreichen der Ausfuhr unter demselben Namen bleibt erlaubt", async () => {
  await istErlaubt(`export { terminateAndBillCall } from ${HERKUNFT};\n`);
});

test("anrufabschluss: Typangaben bleiben erlaubt", async () => {
  await istErlaubt(
    `import type { terminateAndBillCall } from ${HERKUNFT};\nexport interface Wege {\n  terminateAndBillCall: typeof terminateAndBillCall;\n}\n`,
  );
});

test("anrufabschluss: eine Methodenangabe in einem Typ bleibt erlaubt", async () => {
  await istErlaubt("export interface Wege {\n  terminateAndBillCall(auftrag: object): Promise<void>;\n}\n");
});

test("anrufabschluss: der Eingang darf aufrufen", async () => {
  await istErlaubt("export const a = (wege) => wege.terminateAndBillCall({});\n", [EINGANG]);
});

test("anrufabschluss: die Definition bleibt erlaubt", async () => {
  await istErlaubt("export async function terminateAndBillCall(): Promise<void> {}\n", [DEFINITION]);
});

test("anrufabschluss: src hat keinen Aufruf ausserhalb des Eingangs und der Liste", async () => {
  const ergebnisse = await eslint.lintFiles([
    "src/{app,server}.js",
    "src/routes/*.{js,ts}",
    "src/anrufe/routen/*.{js,ts}",
    "src/mcp/routen/*.{js,ts}",
    "src/telephony/*.{js,ts}",
    "src/elevenlabs/*.{js,ts}",
  ]);
  const treffer = ergebnisse.flatMap((ergebnis) => abschlussMeldungen(ergebnis).map((meldung) => `${ergebnis.filePath}:${meldung.line}`));
  assert.deepEqual(treffer, []);
});
