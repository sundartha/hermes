import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

import { geaenderteBereiche } from "../../tools/pruefen.mjs";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");

const ROUTE_POLICY = [
  "const ALIAS_REASON =",
  '  "Umleitung einer getippten Adresse, liefert keine Daten " +',
  '  "und liest keinen Zustand.";',
  "export const PUBLIC_ROUTES = Object.freeze([",
  "  {",
  '    method: "GET",',
  '    path: "/healthz",',
  "    reason:",
  '      "Keep-Alive und Deploy-Wahrheit, nur Commit-SHA " +',
  '      "ohne Rohwert und ohne Secret.",',
  "  },",
  "  {",
  '    method: "GET",',
  '    path: "/api/plans",',
  '    reason: "Oeffentlicher Tarifkatalog ohne Tenant-Daten.",',
  "  },",
  "  {",
  '    method: "GET",',
  '    path: "/alias",',
  "    reason: ALIAS_REASON,",
  "    message:",
  '      "Keep-Alive und Deploy-Wahrheit, nur Commit-SHA " +',
  '      "ohne Rohwert und ohne Secret.",',
  "  },",
  "]);",
  "",
];

const KOSTENARTEN = [
  "export const KOSTENARTEN = {",
  "  sprachminute: {",
  "    gate: true,",
  "    preisquelle:",
  '      "callTariffCentsPerMin ueber tariffCentsPerMin; unbekannte Herkunft " +',
  '      "faellt fail-closed auf den teuersten Satz.",',
  "  },",
  "};",
  "",
];

const ROUTE_X = [
  "export const ROUTE = {",
  '  path: "/x",',
  "  reason:",
  '    "Keep-Alive und Deploy-Wahrheit, nur Commit-SHA " +',
  '    "ohne Rohwert und ohne Secret.",',
  "};",
  "",
];

const DATEIEN = {
  "src/kundenkonto/route-policy.js": ROUTE_POLICY,
  "src/billing/cost-ledger-map.ts": KOSTENARTEN,
  "src/begriffe/kostenarten.ts": KOSTENARTEN,
  "src/routes/x.ts": ROUTE_X,
};

function git(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd: ordner, env: umgebungOhneGit({}), encoding: "utf8" }).trim();
}

function umgebungOhneGit(zusatz) {
  const eintraege = Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"));
  return { ...Object.fromEntries(eintraege), ...zusatz };
}

function legeAn(ordner, pfad, inhalt) {
  mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
  writeFileSync(join(ordner, pfad), inhalt);
}

function probeRepo(staende) {
  const arbeit = mkdtempSync(join(tmpdir(), "mutation-doku-zeilen-"));
  const ordner = join(arbeit, "repo");
  mkdirSync(ordner);
  git(ordner, "init", "-q");
  legeAn(ordner, "test/a.test.js", "");
  for (const [pfad, zeilen] of Object.entries(staende)) legeAn(ordner, pfad, zeilen.join("\n"));
  git(ordner, "add", "--", ".");
  git(ordner, "commit", "-q", "-m", "basis");
  return { arbeit, ordner, basis: git(ordner, "rev-parse", "HEAD") };
}

function ersetzt(zeilen, neueZeilen) {
  return zeilen.map((zeile, index) => neueZeilen[index + 1] ?? zeile);
}

function bereicheNach(nachher, vorher = {}) {
  const probe = probeRepo({ ...DATEIEN, ...vorher });
  const vorherCwd = process.cwd();
  try {
    for (const [pfad, zeilen] of Object.entries(nachher)) legeAn(probe.ordner, pfad, zeilen.join("\n"));
    process.chdir(probe.ordner);
    return geaenderteBereiche(probe.basis);
  } finally {
    process.chdir(vorherCwd);
    rmSync(probe.arbeit, { recursive: true, force: true });
  }
}

test("Geänderte Texte in reason:, …_REASON und preisquelle: der drei Doku-Dateien werden nicht mutiert", () => {
  const preisquelle = ersetzt(KOSTENARTEN, {
    5: '      "callTariffCentsPerMin (billing/metering) ueber tariffCentsPerMin; unbekannte Herkunft " +',
    6: '      "faellt fail-closed auf den hoechsten Satz.",',
  });
  assert.deepEqual(bereicheNach({
    "src/kundenkonto/route-policy.js": ersetzt(ROUTE_POLICY, {
      2: '  "302-Umleitung einer getippten Adresse, liefert keine Daten " +',
      3: '  "und liest nie einen Zustand.";',
      9: '      "Keep-Alive und Deploy-Wahrheit, nur der Commit-SHA " +',
      10: '      "ohne Rohwert, ohne Hash und ohne Secret.",',
      15: '    reason: "Oeffentlicher Tarifkatalog, keine Tenant-Daten.",',
    }),
    "src/billing/cost-ledger-map.ts": preisquelle,
    "src/begriffe/kostenarten.ts": preisquelle,
  }), []);
});

test("Geänderter Code und Texte außerhalb der Doku-Felder werden mutiert: Platzhalter, Bedingung, Feld message:, fremde Textketten, Text neben Code und reason: in einer anderen Datei", () => {
  const vorlage = [...ROUTE_POLICY.slice(0, -1), "const HINWEIS =", '  "erster Teil " +', '  "zweiter Teil.";', "export const BAU = baue(", '  "noch ein Teil " +', '  "letzter Teil.");', "export const GEMISCHT = {", '  reason: "Oeffentlicher Tarifkatalog ohne Tenant-Daten.",', "};", ""];
  const geaendert = {
    "src/kundenkonto/route-policy.js": ersetzt(vorlage, {
      9: "      `Keep-Alive und Deploy-Wahrheit, nur ${sha} ` +",
      15: '    reason: wert ? "a" : "b",',
      22: '      "Keep-Alive und Deploy-Wahrheit, nur der Commit-SHA " +',
      28: '  "zweiter, geaenderter Teil.";',
      30: '  "noch ein anderer Teil " +',
      33: '  reason: "Oeffentlicher Tarifkatalog.", path: "/y",',
    }),
    "src/routes/x.ts": ersetzt(ROUTE_X, { 4: '    "Keep-Alive und Deploy-Wahrheit, nur der Commit-SHA " +' }),
  };
  assert.deepEqual(bereicheNach(geaendert, { "src/kundenkonto/route-policy.js": vorlage }), [
    { datei: "src/kundenkonto/route-policy.js", von: 9, bis: 9 },
    { datei: "src/kundenkonto/route-policy.js", von: 15, bis: 15 },
    { datei: "src/kundenkonto/route-policy.js", von: 22, bis: 22 },
    { datei: "src/kundenkonto/route-policy.js", von: 28, bis: 28 },
    { datei: "src/kundenkonto/route-policy.js", von: 30, bis: 30 },
    { datei: "src/kundenkonto/route-policy.js", von: 33, bis: 33 },
    { datei: "src/routes/x.ts", von: 4, bis: 4 },
  ]);
});

test("eine Doku-Zeile und eine Verhaltenszeile derselben Datei: nur die Verhaltenszeile ist Bereich und mutanten zählt nur ihre Mutanten", () => {
  const nachher = ersetzt(ROUTE_POLICY, { 7: '    path: "/gesund",', 9: '      "Keep-Alive und Deploy-Wahrheit, nur der Commit-SHA " +' });
  assert.deepEqual(bereicheNach({ "src/kundenkonto/route-policy.js": nachher }), [{ datei: "src/kundenkonto/route-policy.js", von: 7, bis: 7 }], "Erwartet: nur die Zeile path: ist Bereich, nicht die Textzeile von reason:");
  const probe = probeRepo(DATEIEN);
  try {
    legeAn(probe.ordner, "src/kundenkonto/route-policy.js", nachher.join("\n"));
    const lauf = spawnSync(process.execPath, [PRUEFEN, "mutanten", "--basis", probe.basis], { cwd: probe.ordner, env: umgebungOhneGit({}), encoding: "utf8" });
    const zeilen = lauf.stdout.split("\n");
    assert.ok(zeilen.includes("src/kundenkonto/route-policy.js:7 StringLiteral"), `Erwartet: mutanten listet den Mutanten der Zeile path:.\n${lauf.stdout}${lauf.stderr}`);
    assert.ok(!zeilen.includes("src/kundenkonto/route-policy.js:9 StringLiteral"), `Erwartet: mutanten listet keinen Mutanten der Textzeile von reason:.\n${lauf.stdout}`);
    assert.ok(zeilen.includes("1 Mutanten, 1 Teile"), `Erwartet: mutanten zählt nur den Mutanten der Verhaltenszeile.\n${lauf.stdout}${lauf.stderr}`);
    assert.equal(lauf.status, 0, lauf.stdout + lauf.stderr);
  } finally {
    rmSync(probe.arbeit, { recursive: true, force: true });
  }
});
