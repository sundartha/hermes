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

const FESTE_VERBINDUNG = [
  ["connect mit fester Zahl", "const net = {};\nnet.connect(4321);\n"],
  ["connect mit Zahl und Host", 'const net = {};\nnet.connect(4321, "127.0.0.1");\n'],
  ["connect mit Optionsobjekt", 'const net = {};\nnet.connect({ port: 4321, host: "127.0.0.1" });\n'],
  ["createConnection mit fester Zahl", "const net = {};\nnet.createConnection(4321);\n"],
];

for (const [name, quelltext] of FESTE_VERBINDUNG) {
  test(`Verbindung zu festem Port in neuer Testdatei: ${name} meldet Zeile, Muster und den Weg`, async () => {
    const gefunden = await wackel(quelltext);
    assert.equal(gefunden.length, 1);
    assert.equal(gefunden[0].line, 2);
    assert.match(gefunden[0].message, /fester Port/);
    assert.match(gefunden[0].message, /listen\(0\) und den Port aus address\(\)\.port lesen, nach dem Test schließen/);
  });
}

const FREIE_VERBINDUNG = [
  ["connect mit Variable", "const net = {};\nconst port = Number(process.env.X);\nnet.connect(port);\n"],
  ["connect mit Port 0 im Optionsobjekt", "const net = {};\nnet.connect({ port: 0 });\n"],
  ["connect mit Pfad", 'const net = {};\nnet.connect("/tmp/x.sock");\n'],
  ["connect ohne Argument", "const net = {};\nnet.connect();\n"],
];

for (const [name, quelltext] of FREIE_VERBINDUNG) {
  test(`freie Verbindung in neuer Testdatei: ${name} bleibt grün`, async () => {
    assert.deepEqual(await wackel(quelltext), []);
  });
}
