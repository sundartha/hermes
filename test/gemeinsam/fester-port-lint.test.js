import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

import { befundSchluessel } from "../../tools/eslint-rules/bestand.js";
import testRegeln from "../../tools/eslint-rules/tests.js";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });
const PROBE = "test/anrufe/probe-fester-port.test.js";

async function portBefunde(quelltext, datei = PROBE) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages.filter((meldung) => /fester Port/.test(meldung.message));
}

const SCHLECHT = [
  ["listen mit Zahl", "server.listen(3000);\n", 1],
  ["listen mit Zahl und Rückruf", "const a = 1;\nserver.listen(3999, () => a);\n", 2],
  ["listen mit Optionsobjekt", "server.listen({ port: 8080 });\n", 1],
  ["connect mit Zahl", "net.connect(5432, 'x');\n", 1],
  ["createConnection mit Zahl", "net.createConnection(5432);\n", 1],
  ["connect mit Optionsobjekt", "net.connect({ host: 'x', port: 4711 });\n", 1],
  ["listen mit fester Konstante", "const PORT = 3001;\nserver.listen(PORT);\n", 2],
  ["connect mit fester Konstante im Objekt", "const PORT = 3001;\nnet.connect({ port: PORT });\n", 2],
];

for (const [name, quelltext, zeile] of SCHLECHT) {
  test(`fester-port: ${name} wird mit Zeile gemeldet und nennt Port 0`, async () => {
    const befunde = await portBefunde(quelltext);
    assert.equal(befunde.length, 1);
    assert.equal(befunde[0].line, zeile);
    assert.match(befunde[0].message, /fester Port/);
    assert.match(befunde[0].message, /Port 0 nehmen/);
  });
}

const GUT = [
  ["listen(0)", "server.listen(0);\n"],
  ["listen(0) mit Rückruf", "server.listen(0, () => 1);\n"],
  ["listen mit Optionsobjekt Port 0", "server.listen({ port: 0 });\n"],
  ["listen mit Port aus Wert", "server.listen(port);\n"],
  ["listen auf einen Socket-Pfad", "server.listen('/tmp/x.sock');\n"],
  ["connect mit Port aus Wert", "net.connect(server.address().port);\n"],
  ["connect mit Optionsobjekt ohne Port", "net.connect({ path: '/tmp/x' });\n"],
  ["Konstante mit 0", "const PORT = 0;\nserver.listen(PORT);\n"],
  ["Zahl ausserhalb eines Aufrufs", "export const PORT = 3000;\n"],
  ["anderer Aufruf mit Zahl", "melde(3000);\n"],
  ["Adresse als Text", "export const ADRESSE = 'http://127.0.0.1:3999';\n"],
];

for (const [name, quelltext] of GUT) {
  test(`fester-port: ${name} bleibt ohne Meldung`, async () => {
    assert.deepEqual(await portBefunde(quelltext), []);
  });
}

test("fester-port: ausserhalb von test/ gilt die Regel nicht", async () => {
  assert.deepEqual(await portBefunde("server.listen(3000);\n", "tools/probe-fester-port.mjs"), []);
});

test("fester-port: ein Eintrag im Bestand friert genau diesen Aufruf ein, ein zweiter bleibt gemeldet", async () => {
  const ordner = mkdtempSync(join(tmpdir(), "fester-port-"));
  const bestand = join(ordner, "bestand.json");
  writeFileSync(bestand, JSON.stringify({ befunde: [befundSchluessel(PROBE, "server.listen(3000)")] }));
  const mitBestand = new ESLint({
    cwd: WURZEL,
    overrideConfigFile: true,
    overrideConfig: [{ files: ["test/**"], plugins: { "hermes-tests": testRegeln }, rules: { "hermes-tests/fester-port": ["error", { bestand }] } }],
  });
  const [ergebnis] = await mitBestand.lintText("server.listen(3000);\nserver.listen(3000);\nother.listen(4000);\n", { filePath: resolve(WURZEL, PROBE) });
  assert.deepEqual(ergebnis.messages.map((meldung) => meldung.line), [2, 3]);
});
