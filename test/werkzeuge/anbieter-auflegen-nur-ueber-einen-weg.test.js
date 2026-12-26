import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const meldungen = regelMeldungen("hermes/wort-nur-in", "anbieter-auflegen");
const ROUTE = "src/anrufe/routen/api-calls.ts";
const VORSPANN = "src/anrufe/vorspann-ablauf.ts";
const FRISTEN = "src/anrufe/call-lifecycle.ts";
const START = "src/server.js";
const UNBETEILIGT = "src/billing/metering.ts";
const EINGANG = "src/anrufe/call-termination.ts";
const TELNYX_ADAPTER = "src/telephony/adapters/telnyx/voice.js";
const GESPERRTE_DATEIEN = [ROUTE, VORSPANN, FRISTEN, START, UNBETEILIGT];
const VERBOTEN = "export const a = (steuerung) => steuerung.endCallViaCallControl(1);\n";
const MELDUNG = /^anbieter-auflegen: .*legeAnrufAuf/;

async function istRot(quelltext, dateien = GESPERRTE_DATEIEN) {
  for (const datei of dateien) {
    const gefunden = await meldungen(datei, quelltext);
    assert.ok(gefunden.length > 0, `${datei} darf nicht selbst beim Anbieter auflegen: ${quelltext}`);
    assert.match(gefunden[0].message, MELDUNG);
    assert.ok(gefunden[0].message.includes(EINGANG), `die Meldung nennt ${EINGANG}`);
  }
}

async function istErlaubt(quelltext, dateien) {
  await istRot(VERBOTEN);
  for (const datei of dateien) assert.deepEqual(await meldungen(datei, quelltext), [], `${datei}: ${quelltext}`);
}

for (const name of ["endCall", "endCallViaCallControl"]) {
  for (const [fall, quelltext] of [
    ["ein Aufruf am Objekt", `export const a = (x) => x.${name}(1);\n`],
    ["ein Aufruf mit optionaler Verkettung", `export const a = (x) => x?.${name}(1);\n`],
    ["die Weitergabe ohne Aufruf", `export const a = (x, starte) => starte(x.${name});\n`],
    ["die Weitergabe unter demselben Schluessel", `export const a = (x) => ({ ${name}: x.${name} });\n`],
    ["der Zugriff in Klammerschreibweise", `export const a = (x) => x["${name}"](1);\n`],
    ["das Destrukturieren", `export const a = (x) => {\n  const { ${name} } = x;\n  return ${name}(1);\n};\n`],
    ["das Destrukturieren mit Umbenennung", `export const a = (x) => {\n  const { ${name}: weg } = x;\n  return weg(1);\n};\n`],
    ["das Destrukturieren im Parameter", `export const a = ({ ${name}: weg }) => weg(1);\n`],
  ])
    test(`anbieter-auflegen: ${fall} ist rot (${name})`, async () => {
      await istRot(quelltext);
    });
}

test("anbieter-auflegen: eine lokale Variable endCall und ihr Aufruf bleiben erlaubt", async () => {
  await istErlaubt("export const a = (schreibe) => {\n  const endCall = () => schreibe();\n  return endCall();\n};\n", GESPERRTE_DATEIEN);
});

test("anbieter-auflegen: ein Schluessel in einem Objektliteral bleibt erlaubt", async () => {
  await istErlaubt("export const a = (schreibe) => schreibe({ endCall: () => 1, endCallViaCallControl: () => 2 });\n", GESPERRTE_DATEIEN);
});

test("anbieter-auflegen: eine lokale Variable als Kurzschreibweise im Objektliteral bleibt erlaubt", async () => {
  await istErlaubt("export const a = (schreibe) => {\n  const endCall = () => 1;\n  return schreibe({ endCall });\n};\n", GESPERRTE_DATEIEN);
});

test("anbieter-auflegen: Typangaben in einem Interface bleiben erlaubt", async () => {
  await istErlaubt(
    'export interface Steuerung {\n  endCall: (sid: string) => Promise<unknown>;\n  endCallViaCallControl(bein: string): Promise<unknown>;\n}\nexport type Aufleger = Pick<Steuerung, "endCallViaCallControl">;\n',
    [ROUTE, VORSPANN, FRISTEN, UNBETEILIGT],
  );
});

test("anbieter-auflegen: der eine Weg und der Telnyx-Adapter duerfen beim Anbieter auflegen", async () => {
  await istErlaubt(VERBOTEN, [EINGANG, TELNYX_ADAPTER]);
});
