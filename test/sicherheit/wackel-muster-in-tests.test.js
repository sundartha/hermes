import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const eslint = new ESLint({ cwd: WURZEL });
const REGEL = "hermes-tests/kein-wackel-muster";
const NEUE_DATEI = "test/anrufe/neu-ohne-liste.test.js";

async function lint(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  return ergebnis.messages;
}

async function wackel(datei, quelltext) {
  return (await lint(datei, quelltext)).filter((meldung) => meldung.ruleId === REGEL);
}

const FESTER_PORT = [
  ["listen mit fester Zahl", 2, "const server = {};\nserver.listen(4321);\n"],
  ["listen mit fester Zahl und Rückruf", 2, "const server = {};\nserver.listen(4321, () => {});\n"],
  ["listen mit Optionsobjekt", 2, "const server = {};\nserver.listen({ port: 4321 });\n"],
  ["listen mit Zifferntext", 2, 'const server = {};\nserver.listen("4321");\n'],
  ["listen mit Zifferntext im Optionsobjekt", 2, 'const server = {};\nserver.listen({ port: "4321" });\n'],
  ["listen mit Konstante", 3, "const server = {};\nconst PORT = 4321;\nserver.listen(PORT);\n"],
  ["listen mit Konstante aus Zifferntext", 3, 'const server = {};\nconst PORT = "4321";\nserver.listen(PORT);\n'],
  ["listen mit Konstante im Optionsobjekt", 3, "const server = {};\nconst PORT = 4321;\nserver.listen({ port: PORT });\n"],
  ["listen mit Optionsobjekt als Konstante", 3, "const server = {};\nconst optionen = { port: 4321 };\nserver.listen(optionen);\n"],
  ["connect mit fester Zahl", 2, "const net = {};\nnet.connect(4321);\n"],
  ["connect mit Zahl und Host", 2, 'const net = {};\nnet.connect(4321, "127.0.0.1");\n'],
  ["connect mit Optionsobjekt", 2, 'const net = {};\nnet.connect({ port: 4321, host: "127.0.0.1" });\n'],
  ["createConnection mit fester Zahl", 2, "const net = {};\nnet.createConnection(4321);\n"],
];

for (const [name, zeile, quelltext] of FESTER_PORT) {
  test(`fester Port in neuer Testdatei: ${name} meldet Datei, Zeile, Muster und den Weg`, async () => {
    const gefunden = await wackel(NEUE_DATEI, quelltext);
    assert.equal(gefunden.length, 1);
    assert.equal(gefunden[0].line, zeile);
    assert.match(gefunden[0].message, /fester Port/);
    assert.match(gefunden[0].message, /listen\(0\) und den Port aus address\(\)\.port lesen, nach dem Test schließen/);
  });
}

const FREIER_PORT = [
  ["listen(0)", "const server = {};\nserver.listen(0);\n"],
  ["listen(0, Rückruf)", "const server = {};\nserver.listen(0, () => {});\n"],
  ["listen mit Optionsobjekt und Port 0", "const server = {};\nserver.listen({ port: 0 });\n"],
  ["listen mit Konstante 0", "const server = {};\nconst PORT = 0;\nserver.listen(PORT);\n"],
  ["listen mit Zifferntext 0", 'const server = {};\nserver.listen("0");\n'],
  ["listen mit Socket-Pfad", 'const server = {};\nserver.listen("/tmp/x.sock");\n'],
  ["listen mit Socket-Pfad mit Ziffern am Ende", 'const server = {};\nserver.listen("/tmp/x4321");\n'],
  ["listen mit Socket-Name mit Ziffern am Anfang", 'const server = {};\nserver.listen("4321.sock");\n'],
  ["listen mit Variable", "const server = {};\nconst port = Number(process.env.X);\nserver.listen(port);\n"],
  ["listen mit let-Variable", "const server = {};\nlet port = 4321;\nserver.listen(port);\n"],
  ["listen mit Parameter", "const server = {};\nexport const start = (port) => server.listen(port);\n"],
  ["listen ohne Argument", "const server = {};\nserver.listen();\n"],
  ["connect mit Variable", "const net = {};\nconst port = Number(process.env.X);\nnet.connect(port);\n"],
  ["connect mit Port 0 im Optionsobjekt", "const net = {};\nnet.connect({ port: 0 });\n"],
  ["connect mit Pfad", 'const net = {};\nnet.connect("/tmp/x.sock");\n'],
  ["connect ohne Argument", "const net = {};\nnet.connect();\n"],
];

for (const [name, quelltext] of FREIER_PORT) {
  test(`freier Port in neuer Testdatei: ${name} bleibt grün`, async () => {
    assert.deepEqual(await wackel(NEUE_DATEI, quelltext), []);
  });
}

const ABSCHUESSE = [
  ["kill mit SIGKILL", 2, 'const kind = {};\nkind.kill("SIGKILL");\n'],
  ["kill mit 9", 2, "const kind = {};\nkind.kill(9);\n"],
  ["process.kill mit SIGKILL", 1, 'process.kill(process.pid, "SIGKILL");\n'],
  ["kill mit Vorlagentext SIGKILL", 2, "const kind = {};\nkind.kill(`SIGKILL`);\n"],
];

for (const [name, zeile, quelltext] of ABSCHUESSE) {
  test(`harter Abschuss in neuer Testdatei: ${name} meldet Datei, Zeile, Muster und den Weg`, async () => {
    const gefunden = await wackel(NEUE_DATEI, quelltext);
    assert.equal(gefunden.length, 1);
    assert.match(gefunden[0].message, /harter Abschuss/);
    assert.match(gefunden[0].message, /vorher auf den Datenbankstand oder das Ereignis warten, dann beenden/);
    assert.equal(gefunden[0].line, zeile);
  });
}

const SANFTE_ENDEN = [
  ["kill mit SIGTERM", 'const kind = {};\nkind.kill("SIGTERM");\n'],
  ["kill ohne Signal", "const kind = {};\nkind.kill();\n"],
  ["kill mit 15", "const kind = {};\nkind.kill(15);\n"],
  ["kill mit Prozessnummer 0", "process.kill(0, 0);\n"],
  ["Wort SIGKILL nur als Text", 'const erwartet = "SIGKILL";\nexport const a = erwartet;\n'],
  ["anderer Aufruf mit SIGKILL", 'const kind = {};\nkind.beende("SIGKILL");\n'],
];

for (const [name, quelltext] of SANFTE_ENDEN) {
  test(`sanftes Ende in neuer Testdatei: ${name} bleibt grün`, async () => {
    assert.deepEqual(await wackel(NEUE_DATEI, quelltext), []);
  });
}

test("Datei außerhalb von test/ wird nicht geprüft", async () => {
  assert.deepEqual(await wackel("tools/neu-ohne-liste.mjs", 'const kind = {};\nkind.kill("SIGKILL");\n'), []);
});

test("echte Uhr meldet weiter über die bestehende Regel", async () => {
  const gefunden = await lint(NEUE_DATEI, "export const jetzt = Date.now();\n");
  assert.equal(gefunden.length, 1);
  assert.equal(gefunden[0].ruleId, "no-restricted-properties");
  assert.equal(gefunden[0].line, 1);
});
