import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { EREIGNISSE, GRUEN, ROT, bashSchritt, laeuft, runnerUmgebung, workflow } from "../helpers/workflow-ausdruck.js";

const MEDIAN = fileURLToPath(new URL("../../scripts/last/median.mjs", import.meta.url));
const WURZEL = fileURLToPath(new URL("../..", import.meta.url));

const laden = () => import("../../scripts/last/median.mjs");
const logMit = (quote, vorher = "") =>
  `2026-11-17T10:00:00.0000000Z ${vorher}\n2026-11-17T10:00:01.0000000Z ${JSON.stringify({ ergebnis: { fehlerquoteProzent: quote }, urteil: { gruen: true, gruende: [] } })}\n`;

const TABELLE = [
  ["ungerade Anzahl: mittlerer Wert", [0.4, 0.1, 0.3], { anzahl: 3, median: 0.3 }],
  ["gerade Anzahl: Mittel der beiden mittleren", [0.4, 0.1, 0.2, 0.6], { anzahl: 4, median: 0.3 }],
  ["ein Wert", [0.7], { anzahl: 1, median: 0.7 }],
  ["Nullwerte zaehlen", [0, 0, 0.5], { anzahl: 3, median: 0 }],
  ["keine Werte", [], { anzahl: 0, median: undefined }],
];

for (const [name, quoten, erwartet] of TABELLE) {
  test(`Lastlauf-Median: ${name}`, async () => {
    const { medianDerLogs } = await laden();
    assert.deepEqual(medianDerLogs(quoten.map((q) => logMit(q))), erwartet);
  });
}

test("Lastlauf-Median: nur die letzte Ergebniszeile eines Logs zaehlt, Zeilen ohne Ergebnis und kaputte Zeilen werden uebersprungen", async () => {
  const { medianDerLogs } = await laden();
  const log = `${logMit(0.9)}Lastlauf: erster Lauf Fehlerquote 0.9 %\n2026-11-17T10:00:02Z {kaputt\n${logMit(0.2)}2026-11-17T10:00:03Z fertig\n`;
  assert.deepEqual(medianDerLogs([log, "kein Ergebnis", logMit(0.4)]), { anzahl: 2, median: 0.3 });
});

test("Lastlauf-Median: ein Log ohne Zahl als Quote bleibt unberuecksichtigt", async () => {
  const { medianDerLogs } = await laden();
  const ohneZahl = `${JSON.stringify({ ergebnis: { fehlerquoteProzent: "x" } })}\n`;
  assert.deepEqual(medianDerLogs([ohneZahl, logMit(0.5)]), { anzahl: 1, median: 0.5 });
});

test("Lastlauf-Median: Ausgabezeile nennt Anzahl und Median, bei fehlenden Werten den Grund, Exit-Code bleibt 0", async () => {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-median-"));
  try {
    await writeFile(join(ordner, "a.log"), logMit(0.2));
    await writeFile(join(ordner, "b.log"), logMit(0.6));
    const mit = spawnSync(process.execPath, [MEDIAN, ordner], { encoding: "utf8" });
    assert.equal(mit.status, 0);
    assert.equal(mit.stdout, "Median der Fehlerquote der letzten 2 Queue-Laeufe: 0.4 %\n");
    const leer = await mkdtemp(join(tmpdir(), "hermes-median-leer-"));
    const ohne = spawnSync(process.execPath, [MEDIAN, leer], { encoding: "utf8" });
    await rm(leer, { recursive: true, force: true });
    assert.equal(ohne.status, 0);
    assert.equal(ohne.stdout, "Median der Fehlerquote der letzten Queue-Laeufe: keine Werte vorhanden\n");
    const fehlt = spawnSync(process.execPath, [MEDIAN, join(ordner, "gibt-es-nicht")], { encoding: "utf8" });
    assert.equal(fehlt.status, 0);
    assert.equal(fehlt.stdout, "Median der Fehlerquote der letzten Queue-Laeufe: keine Werte vorhanden\n");
  } finally {
    await rm(ordner, { recursive: true, force: true });
  }
});

const LASTLAUF_JOB = workflow("ci.yml").jobs.lastlauf;

function medianSchritt() {
  const schritt = LASTLAUF_JOB.steps.find((eintrag) => /scripts\/last\/median\.mjs/.test(eintrag.run ?? ""));
  assert.ok(schritt, "Im Job Lastlauf ruft kein Schritt scripts/last/median.mjs auf");
  return schritt;
}

async function medianSchrittMitGh(ghSkript) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-median-gh-"));
  try {
    await writeFile(join(ordner, "gh"), `#!/usr/bin/env bash\n${ghSkript}\n`, { mode: 0o755 });
    return await bashSchritt(medianSchritt(), { cwd: WURZEL, umgebung: runnerUmgebung({ PATH: `${ordner}:${process.env.PATH}`, GITHUB_REPOSITORY: "o/r" }) });
  } finally {
    await rm(ordner, { recursive: true, force: true });
  }
}

test("Lastlauf-Median: scheitert der Abruf der letzten Läufe, meldet der CI-Schritt das und bleibt grün", async () => {
  const { status, stdout } = await medianSchrittMitGh("exit 1");
  assert.equal(status, 0);
  assert.match(stdout, /^Abruf der letzten Queue-Läufe nicht möglich$/m);
  assert.doesNotMatch(stdout, /keine Werte/);
});

test("Lastlauf-Median: der CI-Schritt holt die Logs der letzten Läufe der Merge-Queue und nennt ihren Median", async () => {
  const logZeile = (quote) => logMit(quote).trim().split("\n").at(-1);
  const { status, stdout, ausgabe } = await medianSchrittMitGh(`case "$2" in
*workflows/ci.yml/runs*event=merge_group*) echo 11; echo 12;;
*runs/11/jobs*) echo 21;;
*runs/12/jobs*) echo 22;;
*jobs/21/logs) echo '${logZeile(0.4)}';;
*jobs/22/logs) echo '${logZeile(0.6)}';;
*) exit 1;;
esac`);
  assert.equal(status, 0, ausgabe);
  assert.match(stdout, /letzten 2 Queue-Laeufe: 0\.5 %/);
});

test("Lastlauf-Median: der CI-Schritt läuft auch nach einem roten Lastlauf, darf die Läufe lesen und macht den Job nie rot", () => {
  const schritt = medianSchritt();
  const kontext = { github: EREIGNISSE.merge_group, inputs: {} };
  assert.equal(laeuft(schritt.if, kontext, GRUEN), true, "nach einem grünen Lastlauf");
  assert.equal(laeuft(schritt.if, kontext, ROT), true, "nach einem roten Lastlauf");
  assert.equal(LASTLAUF_JOB.permissions.actions, "read", "ohne actions: read scheitert jeder Abruf, und der Schritt bleibt trotzdem grün");
  assert.equal(schritt["continue-on-error"], true);
});
