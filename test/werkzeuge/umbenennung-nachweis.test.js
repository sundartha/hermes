import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { commitAll, probeRepository, runIn, writeFiles } from "../gemeinsam/umgebung.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const ROT = 1;
const ALT = "export function wahl(a, b) {\n  return a || b;\n}\n";

function umbenennung(context, { vorher, nachher }) {
  const repo = probeRepository(context, vorher);
  const basis = runIn(repo, "git", ["rev-parse", "HEAD"]).stdout.trim();
  for (const alt of Object.keys(vorher)) if (!(alt in nachher)) rmSync(join(repo, alt));
  writeFiles(repo, nachher);
  commitAll(repo, "Stand");
  const lauf = runIn(repo, process.execPath, [join(WURZEL, "tools/pruefen.mjs"), "umbenennung", "--basis", basis]);
  return { status: lauf.status, ausgabe: `${lauf.stdout}${lauf.stderr}` };
}

const paarZeilen = ({ ausgabe }) => ausgabe.split("\n").filter((zeile) => zeile.includes(".js → ") || zeile.includes(".mjs → "));

const GEAENDERT = "geändert (Laufzeitcode nach Entfernen der Typen anders als vorher).";
const EIGENER_PFAD = "geändert (Laufzeitcode liest den eigenen Dateipfad (import.meta, __filename, module)).";
const NICHT_LESBAR = "geändert (TypeScript-Syntax mit Laufzeitwirkung (enum, Parameter-Property, <T>-Assertion, namespace mit Werten) oder Laufzeitcode nicht lesbar).";

const ROTE_PAARE = [
  ["src/dateiname", "export const datei = __filename;\n", "export const datei = __filename;\n", EIGENER_PFAD],
  ["src/enum", "export const A = 1;\n", "export enum A { Eins }\n", NICHT_LESBAR],
  ["src/importiert", 'import { a } from "./a.js";\nexport const b = a;\n', 'import { a } from "./a.ts";\nexport const b = a;\n', GEAENDERT],
  ["src/meta", "export const url = import.meta.url;\n", "export const url = import.meta.url;\n", EIGENER_PFAD],
  ["src/oder", ALT, "export function wahl(a, b) {\n  return a ?? b;\n}\n", GEAENDERT],
  ["src/parameter", "export class K {\n  constructor(a) {\n    this.a = a;\n  }\n}\n", "export class K {\n  constructor(readonly a: string) {}\n}\n", NICHT_LESBAR],
  ["src/unlesbar", "export const a = 1;\n", "export const a = ;\n", NICHT_LESBAR],
];

test("Umbenennungen, die das Verhalten ändern können, sind rot, und jedes Paar nennt seinen Grund: ??, enum, Parameter-Property, import.meta, __filename, unlesbar, Import einer nicht umbenannten Datei", (context) => {
  const bleibt = { "src/a.js": "export const a = 1;\n" };
  const ergebnis = umbenennung(context, {
    vorher: { ...bleibt, ...Object.fromEntries(ROTE_PAARE.map(([name, alt]) => [`${name}.js`, alt])) },
    nachher: { ...bleibt, ...Object.fromEntries(ROTE_PAARE.map(([name, , neu]) => [`${name}.ts`, neu])) },
  });
  assert.equal(ergebnis.status, ROT, ergebnis.ausgabe);
  assert.deepEqual(paarZeilen(ergebnis), ROTE_PAARE.map(([name, , , grund]) => `${name}.js → ${name}.ts: ${grund}`));
});

test("Umbenennungen mit ergänzten Typen, Kommentaren und Importen mitumbenannter Dateien sind grün, auch von .mjs zu .mts", (context) => {
  const ergebnis = umbenennung(context, {
    vorher: {
      "src/a.js": "export const a = 1;\n",
      "src/b.js": 'import { a } from "./a.js";\nexport const b = a;\n',
      "src/kommentar.js": ALT,
      "src/typen.js": ALT,
      "tools/x.mjs": "export const a = (b) => b;\n",
    },
    nachher: {
      "src/a.ts": "export const a = 1;\n",
      "src/b.ts": 'import { a } from "./a.ts";\nexport const b = a;\n',
      "src/kommentar.ts": "// Wahl\n\nexport function wahl(a, b) {\n  /* a */ return a || b;\n}\n",
      "src/typen.ts": 'import type { Foo } from "./foo.js";\ninterface Optionen { a: string }\nexport function wahl(a: string | undefined, b: string): string {\n  return a || b;\n}\n',
      "tools/x.mts": "export const a = (b: string): string => b;\n",
    },
  });
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
  assert.deepEqual(paarZeilen(ergebnis), [
    "src/a.js → src/a.ts: nur Typen ergänzt, Laufzeitcode gleich.",
    "src/b.js → src/b.ts: nur Typen ergänzt, Laufzeitcode gleich.",
    "src/kommentar.js → src/kommentar.ts: nur Typen ergänzt, Laufzeitcode gleich.",
    "src/typen.js → src/typen.ts: nur Typen ergänzt, Laufzeitcode gleich.",
    "tools/x.mjs → tools/x.mts: nur Typen ergänzt, Laufzeitcode gleich.",
  ]);
});

test("Ohne Umbenennung: grün und Hinweis", (context) => {
  const ergebnis = umbenennung(context, { vorher: { "src/x.js": ALT }, nachher: { "src/x.js": "export const y = 1;\n" } });
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /Keine Umbenennung \.js→\.ts\./);
});
