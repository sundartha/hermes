import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });
const REGEL = "hermes-tests/kein-wackel-muster";
const NEUE_DATEI = "test/anrufe/neu-ohne-liste.test.js";

async function wackel(quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, NEUE_DATEI) });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL);
}

const FESTER_PORT = [
  ["Konstante mit Zahl", "const server = {};\nconst PORT = 4321;\nserver.listen(PORT);\n"],
  ["Konstante mit Zifferntext", 'const server = {};\nconst PORT = "4321";\nserver.listen(PORT);\n'],
  ["Zifferntext", 'const server = {};\n\nserver.listen("4321");\n'],
  ["Konstante im Optionsobjekt", "const server = {};\nconst PORT = 4321;\nserver.listen({ port: PORT });\n"],
  ["Zifferntext im Optionsobjekt", 'const server = {};\n\nserver.listen({ port: "4321" });\n'],
  ["Konstante mit Optionsobjekt", "const server = {};\nconst optionen = { port: 4321 };\nserver.listen(optionen);\n"],
];

for (const [name, quelltext] of FESTER_PORT) {
  test(`fester Port: ${name} meldet genau einen Fund in der Zeile des Aufrufs`, async () => {
    const gefunden = await wackel(quelltext);
    assert.equal(gefunden.length, 1);
    assert.equal(gefunden[0].line, 3);
    assert.match(gefunden[0].message, /fester Port/);
  });
}

const KEIN_FESTER_PORT = [
  ["listen(0)", "const server = {};\nserver.listen(0);\n"],
  ["Konstante 0", "const server = {};\nconst PORT = 0;\nserver.listen(PORT);\n"],
  ["Zifferntext 0", 'const server = {};\nserver.listen("0");\n'],
  ["Socket-Pfad", 'const server = {};\nserver.listen("/tmp/x.sock");\n'],
  ["Socket-Pfad mit Ziffern am Ende", 'const server = {};\nserver.listen("/tmp/x4321");\n'],
  ["Socket-Name mit Ziffern am Anfang", 'const server = {};\nserver.listen("4321.sock");\n'],
  ["Wert erst zur Laufzeit", "const server = {};\nconst port = Number(process.env.X);\nserver.listen(port);\n"],
  ["let-Variable", "const server = {};\nlet port = 4321;\nserver.listen(port);\n"],
  ["Parameter", "const server = {};\nexport const start = (port) => server.listen(port);\n"],
  ["listen ohne Argument", "const server = {};\nserver.listen();\n"],
];

for (const [name, quelltext] of KEIN_FESTER_PORT) {
  test(`kein fester Port: ${name} bleibt grün`, async () => {
    assert.deepEqual(await wackel(quelltext), []);
  });
}
