import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ORDNER = fileURLToPath(new URL("../../.github/workflows/", import.meta.url));
const alle = () => readdirSync(ORDNER).filter((datei) => datei.endsWith(".yml")).map((datei) => ({ name: datei.replace(/\.yml$/, ""), text: readFileSync(`${ORDNER}${datei}`, "utf8") }));
const bereinigt = (name) => name.trim().replace(/^["']|["']$/g, "");

function eintraege(zeilen) {
  const nichtLeer = zeilen.split("\n").filter(Boolean);
  return nichtLeer.map((zeile) => bereinigt(zeile.replace(/^ *- /, "")));
}

function nachgestartet(text) {
  const abschnitt = /^ {2}workflow_run:\n((?: {4}.*\n)+)/m.exec(text)?.[1] ?? "";
  const fluss = [...abschnitt.matchAll(/^ {4}workflows:\s*\[([^\]]*)\]/gm)].flatMap(([, liste]) => liste.split(",").map(bereinigt));
  const bloecke = [...abschnitt.matchAll(/^ {4}workflows:[ \t]*\n((?: {4,6}- .*\n)+)/gm)].flatMap(([, zeilen]) => eintraege(zeilen));
  return [...fluss, ...bloecke];
}

function selbstnachstarter(dateien) {
  return dateien.filter(({ text }) => {
    const eigener = /^name: (.+)$/m.exec(text)?.[1];
    return eigener !== undefined && nachgestartet(text).includes(bereinigt(eigener));
  }).map(({ name }) => name);
}

const kopf = (liste) => `name: Eigener\non:\n  workflow_run:\n${liste}    types: [completed]\n`;

test("Die Liste der nachgestarteten Workflows wird in Block- und Flussschreibweise gelesen", () => {
  const faelle = [
    ["Blockschreibweise", kopf("    workflows:\n      - paket-gemeldet\n"), ["paket-gemeldet"]],
    ["Blockschreibweise mit Einrückung 4 und Anführungszeichen", kopf("    workflows:\n    - \"a\"\n    - 'b'\n"), ["a", "b"]],
    ["Flussschreibweise", kopf("    workflows: [paket-gemeldet, \"b\"]\n"), ["paket-gemeldet", "b"]],
    ["keine Liste", kopf(""), []],
  ];
  for (const [fall, text, erwartet] of faelle) assert.deepEqual(nachgestartet(text), erwartet, fall);
});

test("Ein Workflow, der sich in Blockschreibweise selbst nachstartet, wird mit Namen gemeldet", () => {
  const selbst = { name: "selbst", text: kopf("    workflows:\n      - Eigener\n") };
  const fremd = { name: "fremd", text: kopf("    workflows:\n      - Anderer\n") };
  assert.deepEqual(selbstnachstarter([selbst, fremd]), ["selbst"]);
});

test("Kein echter Workflow startet sich über workflow_run selbst nach, auch nicht in Blockschreibweise", () => {
  assert.deepEqual(selbstnachstarter(alle()), []);
});
