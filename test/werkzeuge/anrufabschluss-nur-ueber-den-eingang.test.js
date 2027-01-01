import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const meldungen = regelMeldungen("hermes/wort-nur-in", "anrufabschluss");
const ROUTE = "src/anrufe/routen/api-read.ts";
const TELEFONIE = "src/anrufe/webhook-idempotenz.ts";
const ANBIETER = "src/elevenlabs/probe-abschluss.js";
const EINGANG = "src/anrufe/anruf-abschluss.ts";
const DEFINITION = "src/anrufe/call-termination.ts";
const HERKUNFT = '"../anrufe/call-termination.ts"';

async function istRot(quelltext, anzahl = 1, dateien = [ROUTE, TELEFONIE, ANBIETER]) {
  for (const datei of dateien) {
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

for (const [stelle, datei] of [
  ["der Nachlauf der Anbieter-Abfrage", "src/elevenlabs/gespraech-beenden.ts"],
  ["der Vorspann-Ablauf", "src/anrufe/vorspann-ablauf.ts"],
  ["der Vorspann ohne Zustand", "src/anrufe/vorspann-ohne-zustand.ts"],
])
  test(`anrufabschluss: ${stelle} schliesst keinen Anruf selbst ab`, async () => {
    await istRot("export const a = (wege) => wege.terminateAndBillCall({});\n", 1, [datei]);
    await istRot("export const a = ({ terminateAndBillCall: raeumeAb }) => raeumeAb({});\n", 1, [datei]);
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
