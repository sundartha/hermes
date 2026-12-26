import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { runnerUmgebung } from "./workflow-ausdruck.js";

const WERKZEUG = resolve(import.meta.dirname, "../../tools/testverteilung.mjs");
const KUERZESTE_MS = 1000;
const SCHRITT = 7919;
const SPANNE = 9973;

export function gestreuteDauern(dateien) {
  return Object.fromEntries(
    dateien.map((datei, index) => [datei, KUERZESTE_MS + ((index * SCHRITT) % SPANNE)]),
  );
}

export function gleichzeitigeDateien(npmArgumente) {
  const treffer = /^--test-concurrency=(\d+)$/m.exec((npmArgumente ?? []).join("\n"));
  assert.ok(treffer, `npm test bekommt --test-concurrency, erhalten: ${npmArgumente?.join(" ")}`);
  return Number(treffer[1]);
}

export async function verteilungFuer(dateien, { dauern, teile, gleichzeitig }) {
  const ordner = mkdtempSync(join(tmpdir(), "verteilung-soll-"));
  try {
    const dauerDatei = join(ordner, "dauer.json");
    writeFileSync(dauerDatei, JSON.stringify(dauern));
    const optionen = { teile, gleichzeitig, dauern: dauerDatei };
    const argumente = Object.entries(optionen).flatMap(([name, wert]) => [`--${name}`, String(wert)]);
    const lauf = await skriptLauf(
      "testverteilung.mjs verteilen",
      [process.execPath, WERKZEUG, "verteilen", ...argumente, ...dateien],
      { env: runnerUmgebung() },
    );
    assert.equal(
      lauf.status,
      0,
      `testverteilung.mjs verteilt für ${gleichzeitig} gleichzeitige Dateien; stderr: ${lauf.stderr}`,
    );
    return JSON.parse(lauf.stdout);
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}
