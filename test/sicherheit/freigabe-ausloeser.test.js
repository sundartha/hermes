import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const WORKFLOW = readFileSync(join(REPO_ROOT, ".github/workflows/freigabe.yml"), "utf8");
const ZEILEN = WORKFLOW.split("\n");
const FREIGABE_AUFRUF = "node tools/freigabe.mjs";
const GITHUB_BASH = ["--noprofile", "--norc", "-eo", "pipefail"];
const BASH_FRIST_MS = 30_000;
const FREIGABE_OHNE_BEFUND = 0;
const FREIGABE_MIT_BEFUND = 1;
const FREIGABE_ABSTURZ = 2;
const ALLE_CODES = [FREIGABE_OHNE_BEFUND, FREIGABE_MIT_BEFUND, FREIGABE_ABSTURZ];
const PR_EREIGNISSE = ["pull_request", "pull_request_review"];
const VERBINDLICHE_EREIGNISSE = ["merge_group", "", "push", "unbekannt"];
const ERSATZ_AUSGABE = "Ersatz-Freigabe meldet Code";

const ordner = mkdtempSync(join(tmpdir(), "freigabe-ausloeser-"));
after(() => rmSync(ordner, { recursive: true, force: true }));

function einrueckung(zeile) {
  return zeile.length - zeile.trimStart().length;
}

function block(start, tiefe) {
  const ende = ZEILEN.findIndex((zeile, index) => index > start && zeile.trim() !== "" && einrueckung(zeile) <= tiefe);
  return ZEILEN.slice(start + 1, ende === -1 ? ZEILEN.length : ende);
}

function typenListe(text) {
  const eintraege = text.split(",");
  return eintraege.map((typ) => typ.trim()).sort();
}

function ausloeser() {
  const start = ZEILEN.indexOf("on:");
  const zeilen = block(start, 0);
  const ergebnis = {};
  let aktuell = null;
  for (const zeile of zeilen) {
    const inhalt = zeile.trim();
    if (einrueckung(zeile) === 2 && inhalt.endsWith(":")) {
      aktuell = inhalt.slice(0, -1);
      ergebnis[aktuell] = [];
    } else if (aktuell && inhalt.startsWith("types: [") && inhalt.endsWith("]")) {
      ergebnis[aktuell] = typenListe(inhalt.slice("types: [".length, -1));
    }
  }
  return ergebnis;
}

const SCHRITT_ANFANG = "      - ";
const SCHRITT_TIEFE = "        ";

function schrittZeilen(zeilen) {
  return zeilen.map((zeile, index) => (index === 0 ? SCHRITT_TIEFE + zeile.slice(SCHRITT_ANFANG.length) : zeile));
}

function freigabeSchritt() {
  const anfaenge = ZEILEN.flatMap((zeile, index) => (zeile.startsWith(SCHRITT_ANFANG) ? [index] : []));
  const schritte = anfaenge.map((start, nummer) => schrittZeilen(ZEILEN.slice(start, anfaenge[nummer + 1] ?? ZEILEN.length)));
  const schritt = schritte.find((zeilen) => zeilen.some((zeile) => zeile.includes(FREIGABE_AUFRUF)));
  assert.ok(schritt, "der Workflow hat einen Schritt mit node tools/freigabe.mjs");
  return schritt;
}

function schluessel(schritt, name) {
  return schritt.filter((zeile) => zeile.startsWith(`${SCHRITT_TIEFE}${name}:`));
}

function runBlock() {
  const schritt = freigabeSchritt();
  const start = schritt.findIndex((zeile) => zeile.startsWith(`${SCHRITT_TIEFE}run:`));
  assert.notEqual(start, -1, "der Freigabe-Schritt hat einen run:-Block");
  const kopf = schritt[start].slice(`${SCHRITT_TIEFE}run:`.length).trim();
  if (!["|", "|-", "|+", ">", ">-", ">+"].includes(kopf)) return `${kopf}\n`;
  const folge = [];
  for (const zeile of schritt.slice(start + 1)) {
    if (zeile.trim() !== "" && einrueckung(zeile) <= SCHRITT_TIEFE.length) break;
    folge.push(zeile);
  }
  const tiefe = Math.min(...folge.filter((zeile) => zeile.trim() !== "").map(einrueckung));
  return `${folge.map((zeile) => zeile.slice(tiefe)).join("\n")}\n`;
}

function ersatzNode() {
  const bin = join(ordner, "bin");
  spawnSync("mkdir", ["-p", bin]);
  const pfad = join(bin, "node");
  writeFileSync(pfad, `#!/bin/sh\necho "${ERSATZ_AUSGABE} $ERSATZ_CODE"\nexit "$ERSATZ_CODE"\n`);
  chmodSync(pfad, 0o755);
  return bin;
}

const ERSATZ_BIN = ersatzNode();

function laufe(ereignis, code) {
  const skript = join(ordner, `schritt-${ereignis || "leer"}-${code}.sh`);
  const zusammenfassung = join(ordner, `zusammenfassung-${ereignis || "leer"}-${code}.md`);
  writeFileSync(skript, runBlock());
  writeFileSync(zusammenfassung, "");
  const lauf = spawnSync("bash", [...GITHUB_BASH, skript], {
    cwd: ordner,
    encoding: "utf8",
    timeout: BASH_FRIST_MS,
    env: {
      PATH: `${ERSATZ_BIN}${delimiter}${process.env.PATH}`,
      GITHUB_EVENT_NAME: ereignis,
      GITHUB_STEP_SUMMARY: zusammenfassung,
      ERSATZ_CODE: String(code),
    },
  });
  return { status: lauf.status, zusammenfassung: readFileSync(zusammenfassung, "utf8") };
}

test("die Freigabe-Prüfung startet bei neuem PR-Kopf, bei eingereichtem Review und in der Merge-Schlange", () => {
  const liste = ausloeser();
  assert.deepEqual(liste.pull_request, ["opened", "reopened", "synchronize"], "pull_request mit opened, reopened, synchronize startet die Freigabe-Prüfung");
  assert.deepEqual(liste.pull_request_review, ["submitted"]);
  assert.deepEqual(liste.merge_group, ["checks_requested"]);
  assert.equal(WORKFLOW.includes("pull_request_target"), false);
});

test("nichts auf Ebene von Workflow, Job oder Schritt hebt die Verbindlichkeit in der Schlange auf", () => {
  assert.equal(WORKFLOW.includes("continue-on-error"), false);
  const schritt = freigabeSchritt();
  assert.deepEqual(schluessel(schritt, "if"), [], "der Freigabe-Schritt hat kein eigenes if:");
  assert.deepEqual(schluessel(schritt, "shell").map((zeile) => zeile.trim()), ["shell: bash"], "der Freigabe-Schritt läuft ausdrücklich mit shell: bash");
  const jobBedingung = ZEILEN.filter((zeile) => zeile.startsWith("    if:"));
  assert.equal(jobBedingung.length, 1);
  assert.match(jobBedingung[0], /github\.event_name == 'merge_group'/);
});

test("der Job bleibt nur lesend ohne gespeicherte Anmeldedaten", () => {
  assert.ok(ZEILEN.includes("permissions: {}"));
  const start = ZEILEN.indexOf("    permissions:");
  assert.notEqual(start, -1);
  const rechte = block(start, 4).filter((zeile) => zeile.trim() !== "").map((zeile) => zeile.trim()).sort();
  assert.deepEqual(rechte, ["contents: read", "issues: read", "pull-requests: read"]);
  assert.match(WORKFLOW, /^\s+persist-credentials: false\s*$/m);
});

for (const ereignis of PR_EREIGNISSE) {
  for (const code of ALLE_CODES) {
    test(`am PR (${ereignis}) ist der Check grün, auch wenn tools/freigabe.mjs mit Code ${code} endet`, () => {
      const lauf = laufe(ereignis, code);
      assert.equal(lauf.status, 0, `bei ${ereignis} endet der Schritt mit Code 0, auch wenn tools/freigabe.mjs mit ${code} endet`);
    });
  }
  for (const code of [FREIGABE_MIT_BEFUND, FREIGABE_ABSTURZ]) {
    test(`am PR (${ereignis}) stehen Befund und Hinweis auf die Merge-Schlange in der Zusammenfassung, wenn tools/freigabe.mjs mit Code ${code} endet`, () => {
      const lauf = laufe(ereignis, code);
      assert.ok(lauf.zusammenfassung.includes(`${ERSATZ_AUSGABE} ${code}`), "die Ausgabe von tools/freigabe.mjs steht in der Zusammenfassung des Jobs");
      assert.match(lauf.zusammenfassung, /am PR nicht verbindlich/, "die Zusammenfassung sagt, dass am PR nichts entschieden wird");
      assert.match(lauf.zusammenfassung, /Merge-Schlange/, "die Zusammenfassung nennt die Merge-Schlange als verbindliche Stelle");
    });
  }
}

for (const ereignis of VERBINDLICHE_EREIGNISSE) {
  test(`bei Ereignis "${ereignis}" ist der Check nur grün, wenn tools/freigabe.mjs ohne Befund endet`, () => {
    assert.equal(laufe(ereignis, FREIGABE_OHNE_BEFUND).status, 0, `bei "${ereignis}" ohne Befund endet der Schritt mit Code 0`);
    assert.notEqual(laufe(ereignis, FREIGABE_MIT_BEFUND).status, 0, `bei "${ereignis}" mit Befund endet der Schritt rot`);
    assert.notEqual(laufe(ereignis, FREIGABE_ABSTURZ).status, 0, `bei "${ereignis}" nach Absturz endet der Schritt rot`);
  });
}
