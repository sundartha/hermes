import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const CODEOWNERS = readFileSync(new URL("../../.github/CODEOWNERS", import.meta.url), "utf8");
const ANTONIO = "@Antonio20045";
const PAKETDATEIEN = ["package.json", "package-lock.json", "apps/web/package.json", "apps/web/package-lock.json"];
const AKTIONS_DATEI = ".github/workflows/ci.yml";
const BISHERIGE_ZEILEN = [
  "/tools/ @Antonio20045 @jonas986",
  "/.github/ @Antonio20045 @jonas986",
  "/.claude/ @Antonio20045 @jonas986",
  "/CLAUDE.md @Antonio20045 @jonas986",
  "eslint.config.* @Antonio20045 @jonas986",
  "eslint-suppressions*.json @Antonio20045 @jonas986",
  "tsconfig*.json @Antonio20045 @jonas986",
  "/.dependency-cruiser.cjs @Antonio20045 @jonas986",
  "/gitleaks.toml @Antonio20045 @jonas986",
  "/docs/sicherheitsgrenzen.md @Antonio20045 @jonas986",
  "/test/testbaenke-run.mjs @Antonio20045 @jonas986",
  "/test/gemeinsam/erfundene-geheimnisse.js @Antonio20045 @jonas986",
  "/src/db/migrations/rueckbau/ @Antonio20045 @jonas986",
  "/scripts/ci/ @Antonio20045 @jonas986",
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

for (const pfad of PAKETDATEIEN) {
  test(`CODEOWNERS: die zuletzt passende Zeile für /${pfad} nennt ${ANTONIO}`, () => {
    const eintrag = letzterPassenderEintrag(pfad);
    assert.ok(eintrag, `In .github/CODEOWNERS passt eine Zeile auf /${pfad}, damit GitHub ${ANTONIO} bei Paket-Updates anfragt`);
    assert.ok(
      eintrag.owner.includes(ANTONIO),
      `Die zuletzt passende Zeile „${eintrag.muster}“ für /${pfad} nennt ${ANTONIO} als Owner`,
    );
  });
}

test(`CODEOWNERS: Aktions-Updates unter /.github/ fragen weiter ${ANTONIO} an`, () => {
  const eintrag = letzterPassenderEintrag(AKTIONS_DATEI);
  assert.equal(eintrag?.muster, "/.github/", "Die zuletzt passende Zeile für Workflows ist /.github/");
  assert.ok(eintrag.owner.includes(ANTONIO), `/.github/ nennt ${ANTONIO}`);
});

test("CODEOWNERS: die bisherigen 14 Zeilen stehen unverändert am Anfang", () => {
  const zeilen = CODEOWNERS.split("\n").slice(0, BISHERIGE_ZEILEN.length);
  assert.deepEqual(zeilen, BISHERIGE_ZEILEN, "Bestehende Zeilen in .github/CODEOWNERS bleiben unverändert");
});
