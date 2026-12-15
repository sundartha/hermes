import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const WEB = resolve(import.meta.dirname, "../../apps/web");
const ASTRO_MINDESTSTAND = "7.4.14";

function leseJson(datei) {
  return JSON.parse(readFileSync(resolve(WEB, datei), "utf8"));
}

function teile(version) {
  const treffer = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  assert.ok(treffer, `Version ${version} ist keine Version der Form x.y.z`);
  return treffer.slice(1).map(Number);
}

function mindestens(version, mindeststand) {
  const ist = teile(version);
  const soll = teile(mindeststand);
  for (const [stelle, wert] of ist.entries()) {
    if (wert !== soll[stelle]) return wert > soll[stelle];
  }
  return true;
}

test("Vergleich mindestens: Tabelle von Version, Mindeststand und Ergebnis", () => {
  const faelle = [
    ["7.4.14", "7.4.14", true],
    ["7.4.15", "7.4.14", true],
    ["7.10.0", "7.4.14", true],
    ["8.0.0", "7.4.14", true],
    ["7.4.13", "7.4.14", false],
    ["7.3.5", "7.4.14", false],
    ["6.9.99", "7.4.14", false],
  ];
  for (const [version, mindeststand, erwartet] of faelle) {
    assert.equal(mindestens(version, mindeststand), erwartet, `${version} gegen ${mindeststand}`);
  }
});

test("Sperrdatei der Website hat astro mindestens 7.4.14", () => {
  const eintrag = leseJson("package-lock.json").packages["node_modules/astro"];
  assert.ok(eintrag, "node_modules/astro fehlt in apps/web/package-lock.json");
  assert.ok(
    mindestens(eintrag.version, ASTRO_MINDESTSTAND),
    `astro in apps/web/package-lock.json soll mindestens ${ASTRO_MINDESTSTAND} sein, ist ${eintrag.version}`,
  );
});

test("apps/web/package.json verlangt astro ab ^7.4.14", () => {
  const paket = leseJson("package.json");
  const bereich = paket.devDependencies?.astro ?? paket.dependencies?.astro;
  assert.ok(bereich, "astro fehlt in apps/web/package.json");
  assert.match(bereich, /^\^\d+\.\d+\.\d+$/, `astro soll als ^-Bereich stehen, steht als ${bereich}`);
  assert.ok(
    mindestens(bereich.slice(1), ASTRO_MINDESTSTAND),
    `apps/web/package.json soll astro ab ^${ASTRO_MINDESTSTAND} verlangen, verlangt ${bereich}`,
  );
});
