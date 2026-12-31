import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { fasseZusammen } from "../../scripts/ausfallproben/gesamtergebnis.mjs";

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

test("alle: die letzte Zeile nennt das Gesamtergebnis, alle roten Proben und jedes Einzelergebnis", async () => {
  const lauf = await ohne();
  assert.equal(lauf.zeilen.length, 6);
  assert.deepEqual(lauf.zeilen.at(-1), {
    probe: "alle",
    ergebnis: "rot",
    grund: "rote Proben: elevenlabs-aus, elevenlabs-langsam, postgres-neustart, instanz-tod, deploy-bei-anruf",
    proben: [
      { probe: "elevenlabs-aus", ergebnis: "rot" },
      { probe: "elevenlabs-langsam", ergebnis: "rot" },
      { probe: "postgres-neustart", ergebnis: "rot" },
      { probe: "instanz-tod", ergebnis: "rot" },
      { probe: "deploy-bei-anruf", ergebnis: "rot" },
    ],
  });
});

const GESAMTERGEBNISSE = [
  {
    fall: "eine von fünf Proben rot: gesamt rot, der Grund nennt sie",
    einzeln: ["gruen", "gruen", "rot", "gruen", "gruen"],
    erwartet: { ergebnis: "rot", grund: "rote Proben: postgres-neustart" },
  },
  {
    fall: "zwei Proben rot: der Grund nennt beide in der Reihenfolge des Laufs",
    einzeln: ["gruen", "rot", "gruen", "gruen", "rot"],
    erwartet: { ergebnis: "rot", grund: "rote Proben: elevenlabs-langsam, deploy-bei-anruf" },
  },
  {
    fall: "alle Proben grün: gesamt grün",
    einzeln: ["gruen", "gruen", "gruen", "gruen", "gruen"],
    erwartet: { ergebnis: "gruen", grund: "alle Proben gruen" },
  },
];

for (const { fall, einzeln, erwartet } of GESAMTERGEBNISSE) {
  test(`alle: ${fall}`, () => {
    const proben = REIHENFOLGE.map((probe, nummer) => ({ probe, ergebnis: einzeln[nummer] }));
    assert.deepEqual(fasseZusammen(proben), erwartet);
  });
}
