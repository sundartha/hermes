import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";

import { geaenderteBereiche } from "../../tools/pruefen.mjs";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const AUSFUEHRBAR = 0o755;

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

function ersetzt(zeilen, nummer, neu) {
  const kopie = [...zeilen];
  kopie[nummer - 1] = neu;
  return kopie;
}

function bereicheNach(pfad, nachher, vorher = DATEIEN[pfad]) {
  const probe = probeRepo({ ...DATEIEN, [pfad]: vorher });
  const vorherCwd = process.cwd();
  try {
    legeAn(probe.ordner, pfad, nachher.join("\n"));
    process.chdir(probe.ordner);
    return geaenderteBereiche(probe.basis);
  } finally {
    process.chdir(vorherCwd);
    rmSync(probe.arbeit, { recursive: true, force: true });
  }
}

test("ein geändertes Textstück in der Fortsetzung eines Felds reason: in src/kundenkonto/route-policy.js wird nicht mutiert", () => {
  const nachher = ersetzt(ROUTE_POLICY, 9, '      "Keep-Alive und Deploy-Wahrheit, nur der Commit-SHA " +');
  assert.deepEqual(bereicheNach("src/kundenkonto/route-policy.js", nachher), [], "Erwartet: eine Textzeile des Felds reason: in src/kundenkonto/route-policy.js liefert keinen Bereich");
});

test("ein geändertes letztes Textstück eines Felds reason: mit Komma in src/kundenkonto/route-policy.js wird nicht mutiert", () => {
  const nachher = ersetzt(ROUTE_POLICY, 10, '      "ohne Rohwert, ohne Hash und ohne Secret.",');
  assert.deepEqual(bereicheNach("src/kundenkonto/route-policy.js", nachher), [], "Erwartet: die letzte Textzeile des Felds reason: liefert keinen Bereich");
});

test("ein einzeiliges Feld reason: mit geändertem Text in src/kundenkonto/route-policy.js wird nicht mutiert", () => {
  const nachher = ersetzt(ROUTE_POLICY, 15, '    reason: "Oeffentlicher Tarifkatalog, keine Tenant-Daten.",');
  assert.deepEqual(bereicheNach("src/kundenkonto/route-policy.js", nachher), [], "Erwartet: eine Zeile reason: \"…\", liefert keinen Bereich");
});

test("geänderte Textstücke einer Konstante …_REASON in src/kundenkonto/route-policy.js werden nicht mutiert", () => {
  const nachher = ersetzt(ersetzt(ROUTE_POLICY, 2, '  "302-Umleitung einer getippten Adresse, liefert keine Daten " +'), 3, '  "und liest nie einen Zustand.";');
  assert.deepEqual(bereicheNach("src/kundenkonto/route-policy.js", nachher), [], "Erwartet: Textzeilen von ALIAS_REASON = liefern keinen Bereich");
});

test("geänderte Textstücke eines Felds preisquelle: in src/billing/cost-ledger-map.ts und src/begriffe/kostenarten.ts werden nicht mutiert", () => {
  const nachher = ersetzt(ersetzt(KOSTENARTEN, 5, '      "callTariffCentsPerMin (billing/metering) ueber tariffCentsPerMin; unbekannte Herkunft " +'), 6, '      "faellt fail-closed auf den hoechsten Satz.",');
  for (const pfad of ["src/billing/cost-ledger-map.ts", "src/begriffe/kostenarten.ts"]) {
    assert.deepEqual(bereicheNach(pfad, nachher), [], `Erwartet: Textzeilen des Felds preisquelle: in ${pfad} liefern keinen Bereich`);
  }
});

test("dasselbe Textstück unter dem Feld message: derselben Datei wird weiter mutiert", () => {
  const nachher = ersetzt(ROUTE_POLICY, 22, '      "Keep-Alive und Deploy-Wahrheit, nur der Commit-SHA " +');
  assert.deepEqual(bereicheNach("src/kundenkonto/route-policy.js", nachher), [{ datei: "src/kundenkonto/route-policy.js", von: 22, bis: 22 }]);
});

test("ein Feld reason: in einer anderen Datei unter src wird weiter mutiert", () => {
  const nachher = ersetzt(ROUTE_X, 4, '    "Keep-Alive und Deploy-Wahrheit, nur der Commit-SHA " +');
  assert.deepEqual(bereicheNach("src/routes/x.ts", nachher), [{ datei: "src/routes/x.ts", von: 4, bis: 4 }]);
});

test("ein Feld reason: mit Bedingung wird weiter mutiert", () => {
  const nachher = ersetzt(ROUTE_POLICY, 15, '    reason: wert ? "a" : "b",');
  assert.deepEqual(bereicheNach("src/kundenkonto/route-policy.js", nachher), [{ datei: "src/kundenkonto/route-policy.js", von: 15, bis: 15 }]);
});

test("ein Template-Literal mit Platzhalter im Feld reason: wird weiter mutiert", () => {
  const nachher = ersetzt(ROUTE_POLICY, 9, "      `Keep-Alive und Deploy-Wahrheit, nur ${sha} ` +");
  assert.deepEqual(bereicheNach("src/kundenkonto/route-policy.js", nachher), [{ datei: "src/kundenkonto/route-policy.js", von: 9, bis: 9 }]);
});

test("ein Textstück, dessen Kette nicht an einem Doku-Feld beginnt, wird weiter mutiert", () => {
  const vorher = [...ROUTE_POLICY.slice(0, -1), "const HINWEIS =", '  "erster Teil " +', '  "zweiter Teil.";', "export const BAU = baue(", '  "noch ein Teil " +', '  "letzter Teil.");', ""];
  const nachher = ersetzt(ersetzt(vorher, 28, '  "zweiter, geaenderter Teil.";'), 30, '  "noch ein anderer Teil " +');
  assert.deepEqual(bereicheNach("src/kundenkonto/route-policy.js", nachher, vorher), [
    { datei: "src/kundenkonto/route-policy.js", von: 28, bis: 28 },
    { datei: "src/kundenkonto/route-policy.js", von: 30, bis: 30 },
  ]);
});

test("eine Zeile, die Textstück und weiteren Code mischt, wird weiter mutiert", () => {
  const nachher = ersetzt(ROUTE_POLICY, 15, '    reason: "Oeffentlicher Tarifkatalog.", path: "/y",');
  assert.deepEqual(bereicheNach("src/kundenkonto/route-policy.js", nachher), [{ datei: "src/kundenkonto/route-policy.js", von: 15, bis: 15 }]);
});

const STRYKER_JE_ZEILE = [
  'import { readFileSync, writeFileSync } from "node:fs";',
  "if (process.argv[2] === 'stryker') {",
  "  const konfiguration = JSON.parse(readFileSync(process.argv[4], 'utf8'));",
  "  const files = {};",
  "  for (const eintrag of konfiguration.mutate) {",
  "    const [, datei, von, bis] = /^(.*):(\\d+)-(\\d+)$/.exec(eintrag);",
  "    files[datei] ??= { mutants: [] };",
  "    for (let zeile = Number(von); zeile <= Number(bis); zeile += 1) files[datei].mutants.push({ id: `${datei}-${zeile}`, mutatorName: 'StringLiteral', location: { start: { line: zeile, column: 1 }, end: { line: zeile, column: 2 } } });",
  "  }",
  "  writeFileSync(konfiguration.jsonReporter.fileName, JSON.stringify({ files }));",
  "}",
  "",
].join("\n");

test("eine Doku-Zeile und eine Verhaltenszeile derselben Datei: nur die Verhaltenszeile ist Bereich und mutanten zählt nur ihre Mutanten", () => {
  const nachher = ersetzt(ersetzt(ROUTE_POLICY, 7, '    path: "/gesund",'), 9, '      "Keep-Alive und Deploy-Wahrheit, nur der Commit-SHA " +');
  assert.deepEqual(bereicheNach("src/kundenkonto/route-policy.js", nachher), [{ datei: "src/kundenkonto/route-policy.js", von: 7, bis: 7 }], "Erwartet: nur die Zeile path: ist Bereich, nicht die Textzeile von reason:");
  const probe = probeRepo(DATEIEN);
  try {
    legeAn(probe.ordner, "src/kundenkonto/route-policy.js", nachher.join("\n"));
    legeAn(probe.arbeit, "stryker.mjs", STRYKER_JE_ZEILE);
    legeAn(probe.arbeit, "bin/npx", `#!/bin/sh\nnode "${join(probe.arbeit, "stryker.mjs")}" "$@"\n`);
    chmodSync(join(probe.arbeit, "bin/npx"), AUSFUEHRBAR);
    const umgebung = umgebungOhneGit({ PATH: `${join(probe.arbeit, "bin")}${delimiter}${process.env.PATH}` });
    delete umgebung.__STRYKER_ACTIVE_MUTANT__;
    delete umgebung.MUTATION_ABDECKUNG;
    delete umgebung.GITHUB_OUTPUT;
    const lauf = spawnSync(process.execPath, [PRUEFEN, "mutanten", "--basis", probe.basis], { cwd: probe.ordner, env: umgebung, encoding: "utf8" });
    const zeilen = lauf.stdout.split("\n");
    assert.ok(zeilen.includes("src/kundenkonto/route-policy.js:7 StringLiteral"), `Erwartet: mutanten listet den Mutanten der Zeile path:.\n${lauf.stdout}${lauf.stderr}`);
    assert.ok(!zeilen.includes("src/kundenkonto/route-policy.js:9 StringLiteral"), `Erwartet: mutanten listet keinen Mutanten der Textzeile von reason:.\n${lauf.stdout}`);
    assert.ok(zeilen.includes("1 Mutanten, 1 Teile"), `Erwartet: mutanten zählt nur den Mutanten der Verhaltenszeile.\n${lauf.stdout}${lauf.stderr}`);
    assert.equal(lauf.status, 0, lauf.stdout + lauf.stderr);
  } finally {
    rmSync(probe.arbeit, { recursive: true, force: true });
  }
});
