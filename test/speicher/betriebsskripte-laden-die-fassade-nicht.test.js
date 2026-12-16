import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

import { ROOT } from "../helpers.js";

const KIND_FRIST_MS = 60_000;
const GROSSE_AUSGABE = 256 * 1024 * 1024;
const DEPCRUISE = path.join(ROOT, "node_modules/.bin/depcruise");
const FASSADE = "src/store.js";
const NUR_TYP = "type-only";
const BETRIEBSSKRIPTE_MIT_IMPORT_SPION = [
  "scripts/iel-geheimnisse.mjs",
  "scripts/el-nummern-registrierung.mjs",
  "scripts/seed-reviewer-demo.mjs",
];

const istStatisch = (abhaengigkeit) =>
  !abhaengigkeit.dynamic && !abhaengigkeit.dependencyTypes.includes(NUR_TYP);

function statischeHuelle(skript) {
  const lauf = spawnSync(
    DEPCRUISE,
    [skript, "--no-config", "--include-only", "^(src|scripts)", "--output-type", "json"],
    { cwd: ROOT, encoding: "utf8", maxBuffer: GROSSE_AUSGABE, timeout: KIND_FRIST_MS },
  );
  assert.equal(lauf.status, 0, `depcruise lief nicht durch:\n${lauf.stderr}`);
  const kanten = new Map(
    JSON.parse(lauf.stdout).modules.map((modul) => [modul.source, modul.dependencies]),
  );
  const erreicht = new Set([skript]);
  const offen = [skript];
  while (offen.length > 0) {
    for (const { resolved: ziel } of (kanten.get(offen.pop()) ?? []).filter(istStatisch)) {
      if (erreicht.has(ziel)) continue;
      erreicht.add(ziel);
      offen.push(ziel);
    }
  }
  return erreicht;
}

for (const skript of BETRIEBSSKRIPTE_MIT_IMPORT_SPION) {
  test(`betriebsskripte-laden-die-fassade-nicht: die statische Importhülle von ${skript} enthält ${FASSADE} nicht`, () => {
    const huelle = statischeHuelle(skript);
    assert.ok(huelle.size > 1, `die Hülle folgt den statischen Importen von ${skript}`);
    assert.equal(
      huelle.has(FASSADE),
      false,
      `erwartet: ${skript} lädt den Store beim Import nicht, auch nicht über einen Importeur, der jetzt die Fassade nutzt`,
    );
  });
}
