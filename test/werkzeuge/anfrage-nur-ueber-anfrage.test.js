import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REGEL = "hermes-tests/anfrage-mit-frist";
const ANFRAGE_DATEI = "src/utils/anfrage.ts";
const PRODUKT = "src/probe-anfrage.js";
const IMPORT = 'import { anfrage } from "./utils/anfrage.ts";\n';
const MIT_FRIST = 'fetch("https://x.test", { signal: AbortSignal.timeout(5000) });\n';
const IMPORT_EINGANG = 'import { anfrage } from "./utils/eingang.ts";\n';

const befunde = regelMeldungen(REGEL);

async function erwarteBefund(quelltext) {
  const gefunden = await befunde(PRODUKT, quelltext);
  assert.equal(gefunden.length, 1, `Anfrage-Regel: ${quelltext} wurde nicht genau einmal gemeldet`);
  assert.match(gefunden[0].message, /`anfrage\(url, \{ fristMs \}\)`/);
  assert.match(gefunden[0].message, /src\/utils\/anfrage\.ts/);
}

async function erwarteKeinen(datei, quelltext) {
  const gefunden = await befunde(datei, quelltext);
  assert.deepEqual(gefunden, [], `Anfrage-Regel: ${datei} wurde gemeldet`);
}

const FAELLE = {
  "ein Aufruf ohne Frist": 'fetch("https://x.test");\n',
  "ein Aufruf mit eigener Frist": MIT_FRIST,
  "ein Alias": 'const f = fetch;\nf("https://x.test");\n',
  "fetch als Standardwert": "export const a = (fetchImpl = fetch) => fetchImpl;\n",
  "fetch als Wert im Objekt": "export const a = { fetchImpl: fetch };\n",
  "fetch als Argument": "export const a = (b) => b(fetch);\n",
  "globalThis.fetch": 'globalThis.fetch("https://x.test");\n',
  "global.fetch als Wert": "export const a = global.fetch;\n",
  "fetch aus globalThis entpackt": 'const { fetch: f } = globalThis;\nf("https://x.test");\n',
  "https.request": 'import https from "node:https";\nhttps.request("https://x.test");\n',
  "http.get": 'import { get } from "node:http";\nget("http://x.test");\n',
};

for (const [name, quelltext] of Object.entries(FAELLE)) {
  test(`Anfrage-Regel: ${name} in src/ ist ein Fehler, der anfrage() nennt`, () => erwarteBefund(quelltext));
}

test("Anfrage-Regel: anfrage() selbst bleibt erlaubt", () =>
  erwarteKeinen(PRODUKT, 'import { anfrage } from "./utils/anfrage.ts";\nanfrage("https://x.test", { fristMs: 5 });\n'));
test("Anfrage-Regel: ein lokaler Parameter namens fetch ist kein globales fetch", () =>
  erwarteKeinen(PRODUKT, "export const a = (fetch) => fetch(1);\n"));
test("Anfrage-Regel: eine Methode namens fetch ist kein globales fetch", () =>
  erwarteKeinen(PRODUKT, "export const a = (b) => b.fetch(1);\n"));
test("Anfrage-Regel: src/utils/anfrage.js darf fetch aufrufen", () => erwarteKeinen(ANFRAGE_DATEI, "export const a = (u) => fetch(u);\n"));
test("Anfrage-Regel: eine andere Datei in src/utils/ darf es nicht", async () => {
  const gefunden = await befunde("src/utils/anderes.js", 'fetch("https://x.test");\n');
  assert.equal(gefunden.length, 1);
});
for (const [name, quelltext] of Object.entries({
  "fetch ohne Frist": 'fetch("https://x.test");\n',
  "http.request ohne Frist": 'import http from "node:http";\nhttp.request("http://x.test");\n',
})) {
  test(`Anfrage-Regel: ${name} ist unter test/ erlaubt, die einzige Frist dort ist die Zeitgrenze des Tests`, () =>
    erwarteKeinen("test/probe-anfrage.js", quelltext));
}

test("Anfrage-Regel: es gibt keine Bestandsliste mehr", () => {
  assert.equal(existsSync(resolve(WURZEL, "tools/basis/anfrage-mit-frist.json")), false);
});

const OHNE_FRIST = {
  "injiziertes _fetch im entpackten Parameter ohne fristMs": `${IMPORT}export function m(c, { _fetch = anfrage } = {}) { return _fetch("https://x.test", { method: "POST" }); }\n`,
  "injiziertes _fetch als Parameter ohne fristMs": `${IMPORT}export function m(c, _fetch = anfrage) { return _fetch("https://x.test", { method: "POST" }); }\n`,
  "anfrage ganz ohne Optionen": `${IMPORT}anfrage("https://x.test");\n`,
  "anfrage mit Optionen ohne Objekt-Literal": `${IMPORT}export const a = (optionen) => anfrage("https://x.test", optionen);\n`,
  "ein Alias von anfrage ohne fristMs": `${IMPORT}const f = anfrage;\nf("https://x.test", {});\n`,
  "anfrage aus dem Kleinhelfer-Eingang ohne Optionen": `${IMPORT_EINGANG}anfrage("https://x.test");\n`,
  "injiziertes _fetch mit anfrage aus dem Kleinhelfer-Eingang ohne fristMs": `${IMPORT_EINGANG}export function m(c, _fetch = anfrage) { return _fetch("https://x.test", { method: "POST" }); }\n`,
  "anfrage mit Spread allein": `${IMPORT}export const a = (rest) => anfrage("https://x.test", { ...rest });\n`,
};

for (const [name, quelltext] of Object.entries(OHNE_FRIST)) {
  test(`Frist-Regel: ${name} wird einmal gemeldet`, async () => {
    const gefunden = await befunde(PRODUKT, quelltext);
    assert.equal(gefunden.length, 1);
    assert.match(gefunden[0].message, /fristMs/);
    assert.match(gefunden[0].message, /src\/utils\/anfrage\.ts/);
  });
}

const MIT_FRIST_ODER_OHNE_ANFRAGE = {
  "_fetch mit fristMs": `${IMPORT}export function m(c, { _fetch = anfrage } = {}) { return _fetch("https://x.test", { fristMs: 5 }); }\n`,
  "anfrage mit fristMs und Spread": `${IMPORT}export const a = (rest) => anfrage("https://x.test", { fristMs: 5, ...rest });\n`,
  "anfrage aus dem Kleinhelfer-Eingang mit fristMs": `${IMPORT_EINGANG}anfrage("https://x.test", { fristMs: 5 });\n`,
  "gleichnamige Funktion aus dem Eingang eines anderen Bereichs": 'import { anfrage } from "./billing/eingang.ts";\nanfrage("https://x.test");\n',
  "Parameter _fetch ohne Vorgabe anfrage": "export function m(c, { _fetch } = {}) { return _fetch('https://x.test', {}); }\n",
  "bloßes Weiterreichen": `${IMPORT}export const a = (c, b) => b(c, { _fetch: anfrage });\nexport const w = (c, _fetch = anfrage) => a(c, { _fetch });\n`,
};

for (const [name, quelltext] of Object.entries(MIT_FRIST_ODER_OHNE_ANFRAGE)) {
  test(`Frist-Regel: ${name} bleibt still`, async () => {
    assert.deepEqual(await befunde(PRODUKT, quelltext), []);
  });
}
