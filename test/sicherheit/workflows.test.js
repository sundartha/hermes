import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const AKTIONEN = ".github/actions";
const ORDNER = [".github/workflows", ...readdirSync(join(REPO_ROOT, AKTIONEN)).map((name) => `${AKTIONEN}/${name}`)];
const YAML = /\.ya?ml$/;
const USES = /^\s*-?\s*uses:\s*(\S+)/gm;
const LOKAL = /^\.\//;
const GEPINNT = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/;
const NPM_INSTALL = /^(?!\s*-?\s*name:).*\bnpm (?:ci|install|i)\b.*$/gm;
const OHNE_SKRIPTE = /--ignore-scripts/;
const PR_AUSLOESER = /^\s*(pull_request|pull_request_review|merge_group):/m;
const AUSDRUCK = /\$\{\{((?:'[^']*'|(?!\}\})[^'])*)\}\}/g;
const TEXT_IM_AUSDRUCK = /'[^']*'/g;
const GEHEIMNIS = /(?<![\w.-])secrets\b(?!\.GITHUB_TOKEN\b)/i;
const HOECHSTE_FRIST = 60;

function dateien() {
  return ORDNER.flatMap((ordner) =>
    readdirSync(join(REPO_ROOT, ordner))
      .filter((name) => YAML.test(name))
      .map((name) => ({ pfad: `${ordner}/${name}`, text: readFileSync(join(REPO_ROOT, ordner, name), "utf8") })),
  );
}

function treffer(muster, verboten) {
  const funde = [];
  for (const { pfad, text } of dateien()) {
    for (const [zeile, wert = zeile] of text.matchAll(muster)) {
      if (verboten(wert)) funde.push(`${pfad}: ${wert.trim()}`);
    }
  }
  return funde;
}

function liestGeheimnis(text) {
  return [...text.matchAll(AUSDRUCK)].some(([, ausdruck]) => GEHEIMNIS.test(ausdruck.replace(TEXT_IM_AUSDRUCK, "''")));
}

function schritteIn(text) {
  const { jobs = {}, runs = {} } = parse(text);
  return [...Object.values(jobs), runs].flatMap(({ steps = [] }) => steps);
}

test("SG-18 Workflow mit pull_request_target wird abgelehnt: kein Workflow nutzt ihn, PR-Workflows lesen keine Geheimnisse", () => {
  const mitTarget = dateien().filter(({ text }) => text.includes("pull_request_target"));
  assert.deepEqual(mitTarget.map(({ pfad }) => pfad), []);
  const prMitGeheimnis = dateien().filter(({ text }) => PR_AUSLOESER.test(text) && liestGeheimnis(text));
  assert.deepEqual(prMitGeheimnis.map(({ pfad }) => pfad), []);
});

test("SG-20 Action mit Tag statt Commit-SHA wird abgelehnt: jede fremde Action ist auf eine volle SHA gepinnt", () => {
  assert.deepEqual(treffer(USES, (ziel) => !LOKAL.test(ziel) && !GEPINNT.test(ziel)), []);
});

test("SG-15 neues Paket mit Install-Skript wird in der CI gestoppt: jede Installation läuft ohne Paket-Skripte", () => {
  assert.deepEqual(treffer(NPM_INSTALL, (zeile) => !OHNE_SKRIPTE.test(zeile)), []);
});

test("Checkout mit gespeichertem Token wird abgelehnt: jeder Checkout setzt persist-credentials: false, sonst liest jeder spätere Schritt das Token aus .git", () => {
  const checkouts = dateien().flatMap(({ pfad, text }) =>
    schritteIn(text)
      .filter(({ uses = "" }) => uses.startsWith("actions/checkout@"))
      .map((schritt) => ({ ort: `${pfad}: ${schritt.name}`, behaelt: schritt.with?.["persist-credentials"] })),
  );
  assert.ok(checkouts.length > 0, "Kein Checkout gefunden, die Prüfung wäre leer");
  assert.deepEqual(checkouts.filter(({ behaelt }) => behaelt !== false).map(({ ort }) => ort), []);
});

for (const datei of ["ci.yml", "mutation.yml"]) {
  test(`Ein hängender Job in ${datei} wird spätestens nach 60 Minuten rot: ohne eigene Frist hält er die Merge-Schlange auf oder kostet bis zu 6 Stunden Rechenzeit`, () => {
    const { jobs } = parse(readFileSync(join(REPO_ROOT, ".github/workflows", datei), "utf8"));
    const ohneFrist = Object.entries(jobs).filter(([, { "timeout-minutes": frist }]) => !(Number.isInteger(frist) && frist > 0 && frist <= HOECHSTE_FRIST));
    assert.deepEqual(ohneFrist.map(([name]) => name), []);
  });
}
