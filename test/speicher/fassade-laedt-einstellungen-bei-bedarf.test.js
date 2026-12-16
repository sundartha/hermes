import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

import { BASE_ENV, ROOT, tempDataDir } from "../helpers.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";

const KIND_FRIST_MS = 30_000;
const SPAETE_ADRESSE = "postgres://spaet-gesetzt.invalid/hermes";
const ADRESS_ZEILE = "ADRESSE ";
const FASSADE = "src/store.js";
const KONFIGURATION = "src/config.ts";

const DEPCRUISE = path.join(ROOT, "node_modules/.bin/depcruise");
const GROSSE_AUSGABE = 64 * 1024 * 1024;
const NUR_TYP = "type-only";
const STATISCH_IMPORTIERTES_SPEICHERMODUL = "src/store/sperre.js";

function speicherImportierenDannUmgebungSetzen() {
  const skript = `await import("./${FASSADE}");
process.env.DATABASE_URL = ${JSON.stringify(SPAETE_ADRESSE)};
process.env.DATA_DIR = ${JSON.stringify(tempDataDir())};
const { config } = await import("./${KONFIGURATION}");
console.log(${JSON.stringify(ADRESS_ZEILE)} + config.store.databaseUrl);`;
  const lauf = spawnSync(process.execPath, ["--input-type=module", "-e", skript], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, DATABASE_URL: undefined, DATA_DIR: undefined }),
    encoding: "utf8",
    timeout: KIND_FRIST_MS,
  });
  const adressZeile = lauf.stdout.split("\n").find((zeile) => zeile.startsWith(ADRESS_ZEILE));
  return { status: lauf.status, ausgabe: `${lauf.stdout}${lauf.stderr}`, adresse: adressZeile?.slice(ADRESS_ZEILE.length) };
}

function abhaengigkeitenAbFassade() {
  const lauf = spawnSync(DEPCRUISE, [FASSADE, "--no-config", "--include-only", "^src", "--output-type", "json"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: GROSSE_AUSGABE,
    timeout: KIND_FRIST_MS,
  });
  assert.equal(lauf.status, 0, `depcruise lief nicht durch:\n${lauf.stderr}`);
  const { modules: module } = JSON.parse(lauf.stdout);
  return new Map(module.map((modul) => [modul.source, modul.dependencies]));
}

const istStatisch = (abhaengigkeit) => !abhaengigkeit.dynamic && !abhaengigkeit.dependencyTypes.includes(NUR_TYP);

function statischeHuelle(start) {
  const abhaengigkeiten = abhaengigkeitenAbFassade();
  const erreicht = new Set([start]);
  const offen = [start];
  while (offen.length > 0) {
    const kanten = abhaengigkeiten.get(offen.pop()) ?? [];
    for (const { resolved: ziel } of kanten.filter(istStatisch)) {
      if (erreicht.has(ziel)) continue;
      erreicht.add(ziel);
      offen.push(ziel);
    }
  }
  return erreicht;
}

test("Speicher-Fassade ohne DATABASE_URL und DATA_DIR importiert: danach gesetzte Umgebung sieht die Konfiguration", () => {
  const { status, ausgabe, adresse } = speicherImportierenDannUmgebungSetzen();
  assert.equal(status, 0, `erwartet: der Import von ${FASSADE} ohne Umgebung bricht nicht ab:\n${ausgabe}`);
  assert.equal(
    adresse,
    SPAETE_ADRESSE,
    `erwartet: ${FASSADE} bindet die Umgebung beim Import nicht, config.store.databaseUrl sieht die danach gesetzte Adresse:\n${ausgabe}`,
  );
});

test("Speicher-Fassade: die statische Importhülle enthält die Konfiguration nicht", () => {
  const huelle = statischeHuelle(FASSADE);
  assert.ok(huelle.has(STATISCH_IMPORTIERTES_SPEICHERMODUL), "die Hülle folgt den statischen Importen der Fassade");
  assert.equal(
    huelle.has(KONFIGURATION),
    false,
    `erwartet: ${FASSADE} erreicht ${KONFIGURATION} nur über await import(…), nicht über statische Importe`,
  );
});
