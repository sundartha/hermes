import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const CI = readFileSync(join(WURZEL, ".github/workflows/ci.yml"), "utf8");
const ERWARTETE_FASSUNG = CI.match(/^\s*GITLEAKS_VERSION:\s*(\S+)\s*$/m)[1];
const EXIT_ROT = 1;
const EXIT_ANDERS = 2;
const GEHEIMNIS = "hier-steht-ein-geheimnis";
const UNBEKANNTE_BASIS = "1".repeat(40);

function gitUmgebung() {
  const umgebung = { ...process.env };
  for (const name of Object.keys(umgebung)) if (name.startsWith("GIT_")) delete umgebung[name];
  return umgebung;
}

function git(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" }).trim();
}

function gitleaksAttrappe(pfad, { protokoll, fassung, exitCode }) {
  writeFileSync(pfad, `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "version") {
  console.log(${JSON.stringify(fassung)});
  process.exit(0);
}
const auswahl = args.find((arg) => arg.startsWith("--log-opts="))?.slice("--log-opts=".length) ?? "--all";
const log = spawnSync("git", ["log", "-p", "-U0", "--format=tformat:commit", ...auswahl.split(" ")], { encoding: "utf8" });
const commits = [];
let datei;
for (const zeile of log.status === 0 ? log.stdout.split("\\n") : []) {
  if (zeile === "commit") commits.push([]);
  else if (zeile.startsWith("+++ ")) datei = zeile.slice("+++ b/".length);
  else if (zeile.startsWith("+")) commits.at(-1).push(datei + ": " + zeile.slice(1));
}
appendFileSync(${JSON.stringify(protokoll)}, JSON.stringify({ regeln: args[args.indexOf("--config") + 1], commits }) + "\\n");
const fund = commits.flat().some((zeile) => zeile.includes(${JSON.stringify(GEHEIMNIS)}));
process.exit(${JSON.stringify(exitCode)} ?? (fund ? 1 : 0));
`);
  chmodSync(pfad, 0o755);
}

function aufrufe(protokoll) {
  return existsSync(protokoll) ? readFileSync(protokoll, "utf8").trim().split("\n").map((zeile) => JSON.parse(zeile)) : [];
}

function commit(ordner, dateien) {
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
    writeFileSync(join(ordner, pfad), inhalt);
  }
  git(ordner, "add", "--", ".");
  git(ordner, "commit", "-q", "-m", "stand");
}

function zustand(ordner) {
  return {
    head: git(ordner, "rev-parse", "HEAD"),
    zweig: git(ordner, "rev-parse", "--abbrev-ref", "HEAD"),
    refs: git(ordner, "for-each-ref"),
    arbeitsordner: git(ordner, "status", "--porcelain"),
  };
}

function inProbe({ fassung = ERWARTETE_FASSUNG, exitCode = null, vorhanden = true, ci = false, aenderung = () => {}, basis }, pruefung) {
  const arbeit = mkdtempSync(join(tmpdir(), "pruefen-gitleaks-"));
  try {
    const ordner = join(arbeit, "probe");
    const attrappen = join(arbeit, "attrappen");
    const kern = join(arbeit, "kern");
    const protokoll = join(arbeit, "gitleaks.log");
    const ohneNamen = join(arbeit, "gitconfig");
    for (const pfad of [ordner, attrappen, kern]) mkdirSync(pfad);
    writeFileSync(ohneNamen, "[user]\n\tuseConfigOnly = true\n");
    symlinkSync(process.execPath, join(kern, "node"));
    symlinkSync(execFileSync("which", ["git"], { encoding: "utf8" }).trim(), join(kern, "git"));
    if (vorhanden) gitleaksAttrappe(join(attrappen, "gitleaks"), { protokoll, fassung, exitCode });
    git(ordner, "init", "-q", "-b", "pr");
    commit(ordner, { "a.txt": "a\n" });
    const start = git(ordner, "rev-parse", "HEAD");
    aenderung(ordner);
    const umgebung = { ...gitUmgebung(), PATH: `${attrappen}:${kern}`, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: ohneNamen };
    delete umgebung.EMAIL;
    if (ci) umgebung.GITHUB_ACTIONS = "true";
    else delete umgebung.GITHUB_ACTIONS;
    const vorher = zustand(ordner);
    const ergebnis = spawnSync("node", [PRUEFEN, "gitleaks", "--basis", basis ?? start], { cwd: ordner, env: umgebung, encoding: "utf8" });
    pruefung({ status: ergebnis.status, text: ergebnis.stdout + ergebnis.stderr, aufrufe: aufrufe(protokoll), vorher, nachher: zustand(ordner) });
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

function geheimnisBleibt(ordner) {
  commit(ordner, { "src/zugang.js": `${GEHEIMNIS}\n` });
  commit(ordner, { "src/neu.js": "neu\n" });
}

function geheimnisWiederEntfernt(ordner) {
  geheimnisBleibt(ordner);
  commit(ordner, { "src/zugang.js": "ersetzt\n" });
}

function alsMergeCommit(aenderung, beimMerge = {}) {
  return (ordner) => {
    git(ordner, "branch", "stamm");
    aenderung(ordner);
    git(ordner, "checkout", "-q", "--detach", "stamm");
    commit(ordner, { "nur-auf-der-basis.txt": `${GEHEIMNIS}\n` });
    git(ordner, "merge", "-q", "--no-ff", "--no-commit", "pr");
    commit(ordner, beimMerge);
  };
}

const MIT_GEHEIMNIS = ["src/neu.js: neu", `src/zugang.js: ${GEHEIMNIS}`];
const OHNE_GEHEIMNIS = ["src/neu.js: neu", "src/zugang.js: ersetzt"];

const GESAMTAENDERUNG = [
  { titel: "ein Geheimnis aus einem früheren Commit, das noch in der Datei steht, ist rot", aenderung: geheimnisBleibt, status: EXIT_ROT, gesehen: MIT_GEHEIMNIS },
  { titel: "ein Geheimnis, das ein späterer Commit entfernt hat, ist grün", aenderung: geheimnisWiederEntfernt, status: 0, gesehen: OHNE_GEHEIMNIS },
  { titel: "am PR (Merge-Commit) ist ein Geheimnis, das noch in der Datei steht, rot", aenderung: alsMergeCommit(geheimnisBleibt), basis: "HEAD^1", status: EXIT_ROT, gesehen: MIT_GEHEIMNIS },
  { titel: "am PR (Merge-Commit) ist ein wieder entferntes Geheimnis grün, und was nur auf der Basis liegt, zählt nicht", aenderung: alsMergeCommit(geheimnisWiederEntfernt), basis: "HEAD^1", status: 0, gesehen: OHNE_GEHEIMNIS },
  { titel: "ein Geheimnis, das erst beim Auflösen eines Merges dazukam, ist rot", aenderung: alsMergeCommit(geheimnisWiederEntfernt, { "src/zugang.js": `${GEHEIMNIS}\n` }), basis: "HEAD^1", status: EXIT_ROT, gesehen: MIT_GEHEIMNIS },
  { titel: "in der Merge-Schlange (ein Commit auf der Basis) ist ein Geheimnis rot", aenderung: (ordner) => commit(ordner, { "src/zugang.js": `${GEHEIMNIS}\n` }), status: EXIT_ROT, gesehen: [`src/zugang.js: ${GEHEIMNIS}`] },
];

for (const { titel, status: erwartet, gesehen, ...probe } of GESAMTAENDERUNG) {
  test(`Secret-Scan: ${titel}`, () => {
    inProbe(probe, ({ status, text, aufrufe: liste }) => {
      assert.deepEqual(liste.map(({ commits }) => commits), [[gesehen]], `gitleaks soll genau die Gesamtänderung gegen die Basis sehen, als einen Commit und mit den echten Dateipfaden\n${text}`);
      assert.equal(status, erwartet, text);
    });
  });
}

test("Secret-Scan: es gelten die Regeln und Ausnahmen aus gitleaks.toml des geprüften Repos", () => {
  inProbe({ aenderung: geheimnisBleibt }, ({ aufrufe: liste }) => {
    assert.deepEqual(liste.map(({ regeln }) => regeln), ["gitleaks.toml"]);
  });
});

for (const { titel, aenderung, erwartet } of [
  { titel: "grün", aenderung: geheimnisWiederEntfernt, erwartet: 0 },
  { titel: "rot", aenderung: geheimnisBleibt, erwartet: EXIT_ROT },
]) {
  test(`Secret-Scan: endet er ${titel}, sind Zweige, HEAD und nicht committete Änderungen wie vorher`, () => {
    const mitOffenerArbeit = (ordner) => {
      aenderung(ordner);
      writeFileSync(join(ordner, "vorgemerkt.txt"), "vorgemerkt\n");
      git(ordner, "add", "--", "vorgemerkt.txt");
      writeFileSync(join(ordner, "a.txt"), "in Arbeit\n");
      writeFileSync(join(ordner, "unbekannt.txt"), "neu\n");
    };
    inProbe({ aenderung: mitOffenerArbeit }, ({ status, text, vorher, nachher }) => {
      assert.equal(status, erwartet, text);
      assert.deepEqual(nachher, vorher);
    });
  });
}

test("Secret-Scan: gibt es die Basis nicht, ist der Schritt rot statt ungeprüft grün", () => {
  inProbe({ aenderung: geheimnisBleibt, basis: UNBEKANNTE_BASIS }, ({ status, text }) => {
    assert.equal(status, EXIT_ROT, text);
  });
});

test("A1 Exit 1 von gitleaks ist rot", () => {
  inProbe({ exitCode: 1 }, ({ status, aufrufe: liste }) => {
    assert.equal(status, EXIT_ROT);
    assert.equal(liste.length, 1);
  });
});

test("A1 jeder andere Exit-Code von gitleaks ist rot", () => {
  inProbe({ exitCode: EXIT_ANDERS }, ({ status }) => {
    assert.equal(status, EXIT_ROT);
  });
});

test("A2 abweichende Fassung ist rot ohne Scan und nennt die Fassung aus ci.yml", () => {
  inProbe({ fassung: "8.0.0" }, ({ status, text, aufrufe: liste }) => {
    assert.equal(status, EXIT_ROT);
    assert.deepEqual(liste, []);
    assert.ok(text.includes(`erwartet ${ERWARTETE_FASSUNG}`), text);
    assert.ok(text.includes("gefunden 8.0.0"), text);
  });
});

test("A3 ohne gitleaks ist der Schritt in der CI rot", () => {
  inProbe({ vorhanden: false, ci: true }, ({ status, text }) => {
    assert.equal(status, EXIT_ROT);
    assert.match(text, /gitleaks nicht installiert/);
  });
});

test("A3 ohne gitleaks ist der Schritt lokal grün und meldet die Übersprungung", () => {
  inProbe({ vorhanden: false }, ({ status, text }) => {
    assert.equal(status, 0);
    assert.match(text, /Gitleaks übersprungen: gitleaks nicht installiert; die CI prüft es\./);
  });
});

test("A4 der CI-Schritt ruft den Schritt von pruefen.mjs auf und gitleaks nicht mehr selbst", () => {
  const schritt = CI.slice(CI.indexOf("- name: Secret-Scan (gitleaks)"), CI.indexOf("- name: Lint"));
  assert.ok(schritt.includes('PATH="$RUNNER_TEMP:$PATH" node tools/pruefen.mjs gitleaks --basis "$BASIS"'));
  assert.ok(!schritt.includes('"$RUNNER_TEMP/gitleaks" git'));
  assert.match(schritt, /GITLEAKS_VERSION: \S+/);
  assert.match(schritt, /GITLEAKS_SHA256: [0-9a-f]{64}/);
  assert.ok(schritt.includes("sha256sum -c"));
});

test("A5 der Standardlauf enthält gitleaks nicht", () => {
  const quelle = readFileSync(PRUEFEN, "utf8");
  const zeile = quelle.match(/^const LOKALE_SCHRITTE = (\[.*\]);$/m)[1];
  assert.deepEqual(JSON.parse(zeile), ["lint", "bestaende", "typen", "architektur", "einstellungen", "tests"], "Erwartet: der Standardlauf enthält den Abgleich der Pflicht-Einstellungen, endet mit tests und enthält gitleaks nicht");
});
