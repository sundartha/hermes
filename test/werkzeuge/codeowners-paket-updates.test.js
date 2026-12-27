import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const CODEOWNERS = readFileSync(new URL("../../.github/CODEOWNERS", import.meta.url), "utf8");
const ANTONIO = "@Antonio20045";
const JONAS = "@jonas986";
const GESCHUETZT = [
  ["tools/pruefen.mjs", [ANTONIO, JONAS]],
  [".github/workflows/ci.yml", [ANTONIO, JONAS]],
  [".github/CODEOWNERS", [ANTONIO, JONAS]],
  [".claude/settings.json", [ANTONIO, JONAS]],
  ["CLAUDE.md", [ANTONIO, JONAS]],
  ["eslint.config.js", [ANTONIO, JONAS]],
  ["eslint-suppressions.json", [ANTONIO, JONAS]],
  ["tsconfig.json", [ANTONIO, JONAS]],
  ["src/ui/widgets/tsconfig.json", [ANTONIO, JONAS]],
  [".dependency-cruiser.cjs", [ANTONIO, JONAS]],
  ["gitleaks.toml", [ANTONIO, JONAS]],
  ["test/testbaenke-run.mjs", [ANTONIO, JONAS]],
  ["test/gemeinsam/erfundene-geheimnisse.js", [ANTONIO, JONAS]],
  ["src/db/migrations/rueckbau/beispiel.sql", [ANTONIO, JONAS]],
  ["scripts/ci/ueberholt.mjs", [ANTONIO, JONAS]],
  ["package.json", [ANTONIO]],
  ["package-lock.json", [ANTONIO]],
  ["apps/web/package.json", [ANTONIO]],
  ["apps/web/package-lock.json", [ANTONIO]],
];

function eintraege() {
  const zeilen = CODEOWNERS.split("\n").map((zeile) => zeile.trim());
  return zeilen
    .filter((zeile) => zeile !== "" && !zeile.startsWith("#"))
    .map((zeile) => {
      const [muster, ...owner] = zeile.split(/\s+/);
      return { muster, owner };
    });
}

function teilAlsRegex(teil) {
  const maskiert = teil.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  return maskiert.replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
}

function musterAlsRegex(muster) {
  const verzeichnis = muster.endsWith("/");
  const kern = verzeichnis ? muster.slice(0, -1) : muster;
  const verankert = kern.startsWith("/") || kern.includes("/");
  const ohneWurzel = kern.replace(/^\//, "");
  const glob = ohneWurzel.split("**").map(teilAlsRegex).join(".*");
  const anfang = verankert ? "^" : "^(?:.*/)?";
  const ende = verzeichnis ? "/.*$" : "(?:/.*)?$";
  return new RegExp(`${anfang}${glob}${ende}`);
}

function letzterPassenderEintrag(pfad) {
  return eintraege()
    .filter(({ muster }) => musterAlsRegex(muster).test(pfad))
    .at(-1);
}

for (const [pfad, personen] of GESCHUETZT) {
  test(`CODEOWNERS: eine Änderung an ${pfad} fragt ${personen.join(" und ")} an`, () => {
    assert.deepEqual(letzterPassenderEintrag(pfad)?.owner.toSorted(), personen);
  });
}
