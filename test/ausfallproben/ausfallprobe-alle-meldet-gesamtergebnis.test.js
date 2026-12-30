import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const REIHENFOLGE = [
  "elevenlabs-aus",
  "elevenlabs-langsam",
  "postgres-neustart",
  "instanz-tod",
  "deploy-bei-anruf",
];

function fuehreAus(zusatz = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["scripts/ausfallproben.mjs", "alle"],
      { cwd: ROOT, env: kindUmgebung(zusatz), maxBuffer: 1 << 24 },
      (fehler, stdout, stderr) => {
        const rohzeilen = stdout.trim().split("\n").filter(Boolean);
        const zeilen = rohzeilen.map((zeile) => JSON.parse(zeile));
        resolve({ code: fehler ? fehler.code : 0, stdout, stderr, zeilen });
      },
    );
  });
}

let ohneLauf = null;
const ohne = () => (ohneLauf ??= fuehreAus({ [POSTGRES_VARIABLE]: undefined }));

test("alle: ohne Postgres sind alle fuenf Proben rot, Gesamt-Exit 1", async () => {
  const lauf = await ohne();
  assert.equal(lauf.code, 1, lauf.stdout + lauf.stderr);
  const einzel = lauf.zeilen.slice(0, REIHENFOLGE.length);
  assert.deepEqual(
    einzel.map((zeile) => zeile.probe),
    REIHENFOLGE,
  );
  for (const zeile of einzel) {
    assert.equal(zeile.ergebnis, "rot", `${zeile.probe} ohne Postgres muss rot sein: ${zeile.grund}`);
    assert.equal(zeile.grund, "HERMES_TEST_POSTGRES_URL fehlt", zeile.probe);
  }
});

test("alle: die letzte Zeile fasst zusammen und ist rot, wenn eine Probe rot ist", async () => {
  const lauf = await ohne();
  const letzte = lauf.zeilen.at(-1);
  assert.equal(lauf.zeilen.length, REIHENFOLGE.length + 1);
  assert.equal(letzte.probe, "alle");
  assert.equal(letzte.ergebnis, "rot");
  assert.deepEqual(
    letzte.proben.map((p) => [p.probe, p.ergebnis]),
    REIHENFOLGE.map((probe) => [probe, "rot"]),
    "ohne Postgres ist jede Probe rot",
  );
  assert.ok(letzte.grund.length > 0);
});
