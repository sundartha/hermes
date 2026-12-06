import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const DATEI = ".github/workflows/node-erkennung.yml";
const gesamt = () => readFileSync(DATEI, "utf8");
const JOB = /\n {2}einreihen:\n[\s\S]*?(?=\n {2}[\w-]+:\n|$)/;
const text = () => gesamt().replace(JOB, "");
const einreihen = () => gesamt().match(JOB)[0];
const schritt = (name) => einreihen().split("\n      - name: ").find((teil) => teil.startsWith(name));

test("startet wöchentlich und von Hand", () => {
  assert.match(text(), /^on:\n {2}schedule:\n {4}- cron: "\d+ \d+ \* \* \d"\n {2}workflow_dispatch:/m);
});

test("ruft die Node-Erkennung auf", () => {
  assert.match(text(), /run: node tools\/mutation-laeufe\.mjs node-erkennung$/m);
});

test("Checkout und gh nutzen das Update-Token, nie GITHUB_TOKEN", () => {
  const inhalt = text();
  assert.match(inhalt, /uses: actions\/checkout@[0-9a-f]{40}\n\s+with:\n\s+token: \$\{\{ secrets\.UPDATE_WORKFLOW_TOKEN \}\}/);
  assert.match(inhalt, /GH_TOKEN: \$\{\{ secrets\.UPDATE_WORKFLOW_TOKEN \}\}/);
  assert.doesNotMatch(inhalt, /GITHUB_TOKEN|github\.token/);
});

test("im Job einreihen steht github.token nur in den zwei lesenden Schritten", () => {
  assert.equal(einreihen().match(/github\.token/g).length, 2);
  assert.match(schritt("Freigabe und Stand prüfen"), /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(schritt("Pflichtprüfungen abwarten"), /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.doesNotMatch(schritt("App-Token erzeugen"), /github\.token|GITHUB_TOKEN/);
  assert.doesNotMatch(schritt("In die Merge-Queue einreihen"), /github\.token|GITHUB_TOKEN/);
  assert.match(schritt("In die Merge-Queue einreihen"), /GH_TOKEN: \$\{\{ steps\.app-token\.outputs\.token \}\}/);
});

test("das Token steht nur in env und with, nie in einem run-Text", () => {
  const zeilen = text().split("\n");
  const mitToken = zeilen.filter((zeile) => zeile.includes("secrets.UPDATE_WORKFLOW_TOKEN"));
  assert.ok(mitToken.length >= 3);
  for (const zeile of mitToken) assert.match(zeile, /^\s+(token|GH_TOKEN|HAT_TOKEN): \$\{\{ secrets\.UPDATE_WORKFLOW_TOKEN \}\}$/);
  assert.doesNotMatch(text(), /set -x|echo "?\$\{?(GH_TOKEN|HAT_TOKEN)/);
});

test("Rechte minimal, kein Auto-Merge", () => {
  const inhalt = text();
  assert.match(inhalt, /^permissions: \{\}$/m);
  assert.match(inhalt, /^ {4}permissions:\n {6}contents: read\n {6}pull-requests: read\n/m);
  assert.doesNotMatch(inhalt, /: write/);
  const schreibend = einreihen().match(/^\s*[\w-]+: write$/gm).map((zeile) => zeile.trim());
  assert.deepEqual(schreibend, ["permission-contents: write", "permission-pull-requests: write"]);
  assert.deepEqual(schritt("App-Token erzeugen").match(/^\s*[\w-]+: write$/gm).map((zeile) => zeile.trim()), schreibend);
  assert.match(einreihen(), /^ {4}permissions:\n {6}contents: read\n {6}pull-requests: read\n/m);
  assert.doesNotMatch(inhalt, /gh pr merge|--auto|auto-merge/i);
});

test("fehlendes Geheimnis beendet den Lauf rot vor dem Aufruf", () => {
  const inhalt = text();
  const pruefung = inhalt.indexOf("test -n \"$HAT_TOKEN\"");
  assert.ok(pruefung > 0);
  assert.match(inhalt, /test -n "\$HAT_TOKEN" \|\| \{ echo "::error::UPDATE_WORKFLOW_TOKEN fehlt[^"]*"; exit 1; \}/);
  assert.ok(pruefung < inhalt.indexOf("mutation-laeufe.mjs node-erkennung"));
  assert.ok(pruefung < inhalt.indexOf("actions/checkout"));
});
