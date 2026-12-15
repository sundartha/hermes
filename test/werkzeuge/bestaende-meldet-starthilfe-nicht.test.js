import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const WARTEZEITEN_LISTE = "tools/basis/echte-wartezeiten.json";
const BESTEHENDER_TEST = "test/anrufe/bestehend.test.js";
const NEUER_TEST = "test/anrufe/neu.test.js";
const OHNE_STARTHILFE = 'import { test } from "node:test";\n\ntest("bleibt", () => {});\n';
const MIT_STARTHILFE = 'import { startServer } from "../helpers.js";\n\nawait startServer();\n';
const JSON_BEFUND = /JSON-Speicher/;
const WARTEZEITEN_GEWACHSEN = /tools\/basis\/echte-wartezeiten\.json: neu oder öfter eingefroren: .*test\/anrufe\/neu\.test\.js/;

function gitUmgebung() {
  const umgebung = { ...process.env };
  for (const name of Object.keys(umgebung)) if (name.startsWith("GIT_")) delete umgebung[name];
  return umgebung;
}

function git(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" }).trim();
}

function schreibe(ordner, pfad, inhalt) {
  mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
  writeFileSync(join(ordner, pfad), inhalt);
}

function committe(ordner, dateien, nachricht) {
  for (const [pfad, inhalt] of Object.entries(dateien)) schreibe(ordner, pfad, inhalt);
  git(ordner, "add", "-A", "--", ".");
  git(ordner, "commit", "-q", "-m", nachricht);
  return git(ordner, "rev-parse", "HEAD");
}

function bestaendeNach(t, basisDateien, standDateien) {
  const ordner = mkdtempSync(join(tmpdir(), "bestaende-starthilfe-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  git(ordner, "init", "-q", "-b", "basis");
  schreibe(ordner, ".gitignore", "node_modules\n");
  symlinkSync(join(WURZEL, "node_modules"), join(ordner, "node_modules"));
  const basis = committe(ordner, basisDateien, "basis");
  committe(ordner, standDateien, "stand");
  const lauf = spawnSync(process.execPath, [PRUEFEN, "bestaende", "--basis", basis], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" });
  return { status: lauf.status, text: `${lauf.stdout}${lauf.stderr}` };
}

test("bestaende: eine neue Testdatei, die startServer aus den Testhilfen aufruft, bekommt keinen Befund zum JSON-Speicher und bleibt grün", (t) => {
  const ergebnis = bestaendeNach(t, { [BESTEHENDER_TEST]: OHNE_STARTHILFE }, { [NEUER_TEST]: MIT_STARTHILFE });
  assert.doesNotMatch(ergebnis.text, JSON_BEFUND, `bestaende meldet zu einer neuen Testdatei mit Starthilfe nichts zum JSON-Speicher:\n${ergebnis.text}`);
  assert.equal(ergebnis.status, 0, `bestaende bleibt grün, wenn nur eine Testdatei mit Starthilfe dazukommt:\n${ergebnis.text}`);
});

test("bestaende: wächst neben der neuen Testdatei mit Starthilfe die Liste der echten Wartezeiten, bleibt der Schritt rot und meldet nur diese Liste", (t) => {
  const basisDateien = { [BESTEHENDER_TEST]: OHNE_STARTHILFE, [WARTEZEITEN_LISTE]: `${JSON.stringify([BESTEHENDER_TEST])}\n` };
  const standDateien = { [NEUER_TEST]: MIT_STARTHILFE, [WARTEZEITEN_LISTE]: `${JSON.stringify([BESTEHENDER_TEST, NEUER_TEST])}\n` };
  const ergebnis = bestaendeNach(t, basisDateien, standDateien);
  assert.notEqual(ergebnis.status, 0, `ein gewachsener anderer Bestand macht bestaende weiter rot:\n${ergebnis.text}`);
  assert.match(ergebnis.text, WARTEZEITEN_GEWACHSEN, `die Meldung nennt den neuen Eintrag der Wartezeiten-Liste:\n${ergebnis.text}`);
  assert.doesNotMatch(ergebnis.text, JSON_BEFUND, `bestaende meldet zu einer neuen Testdatei mit Starthilfe nichts zum JSON-Speicher:\n${ergebnis.text}`);
});
