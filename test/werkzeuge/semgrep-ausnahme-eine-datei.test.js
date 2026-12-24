import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import * as pruefen from "../../tools/pruefen.mjs";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const REGEL = "javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration";
const DATEI = "src/ui/widgets/gemeinsam/bruecke-host.ts";

const AUSNAHME_ZEILE = 3;
const QUELLE = 'a\nb\n  parent.postMessage(message, "*");\nd';
const lies = () => QUELLE;

const befund = (path, check_id, line = path === DATEI ? AUSNAHME_ZEILE : 7) => ({ path, check_id, start: { line }, extra: { message: "Treffer", lines: "requires login" } });

test("Die einzige Ausnahme gilt fuer die Datei der Widget-Bruecke und die Regel wildcard-postmessage", () => {
  assert.ok(Array.isArray(pruefen.SEMGREP_AUSNAHMEN), "SEMGREP_AUSNAHMEN ist eine Liste von Ausnahmen");
  assert.deepEqual(
    pruefen.SEMGREP_AUSNAHMEN.map(({ datei, regel }) => ({ datei, regel })),
    [{ datei: DATEI, regel: REGEL }],
    "SEMGREP_AUSNAHMEN hat genau einen Eintrag, den fuer die Sendezeile der Widget-Bruecke",
  );
});

test("Befund der Regel wildcard-postmessage in der Bruecken-Datei wird nicht gemeldet", () => {
  assert.deepEqual(pruefen.semgrepOhneAusnahme([befund(DATEI, REGEL)], lies), []);
});

test("Dieselbe Regel in jeder anderen Datei bleibt ein Befund", () => {
  const andere = [befund("src/auth.js", REGEL), befund("src/elevenlabs/tts/store.js", REGEL), befund(`test/${DATEI}`, REGEL)];
  assert.deepEqual(pruefen.semgrepOhneAusnahme(andere, lies), andere);
});

test("Jede andere Regel in der Bruecken-Datei bleibt ein Befund", () => {
  const andere = [befund(DATEI, "javascript.lang.security.audit.eval"), befund(DATEI, `${REGEL}.zwei`)];
  assert.deepEqual(pruefen.semgrepOhneAusnahme(andere, lies), andere);
});

test("Ausnahme und Befund gemischt: nur der Befund bleibt", () => {
  const echt = befund("src/auth.js", REGEL, 3);
  assert.deepEqual(pruefen.semgrepOhneAusnahme([befund(DATEI, REGEL), echt], lies), [echt]);
});

function semgrepSchritt(ergebnisse, status) {
  const ordner = mkdtempSync(join(tmpdir(), "semgrep-attrappe-"));
  const programm = join(ordner, "semgrep");
  const antwort = JSON.stringify({ results: ergebnisse, errors: [] });
  writeFileSync(programm, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1; exit 0; fi\nprintf '%s' '${antwort}'\nexit ${status}\n`);
  chmodSync(programm, 0o755);
  mkdirSync(join(ordner, "src/ui/widgets/gemeinsam"), { recursive: true });
  writeFileSync(join(ordner, DATEI), QUELLE);
  const lauf = spawnSync("node", [PRUEFEN, "semgrep", "--basis", "HEAD"], { encoding: "utf8", cwd: ordner, env: { ...process.env, PATH: `${ordner}:${process.env.PATH}` } });
  return { status: lauf.status, ausgabe: lauf.stdout };
}

test("Schritt semgrep ist gruen, wenn nur der Ausnahme-Befund gefunden wird", () => {
  assert.equal(semgrepSchritt([befund(DATEI, REGEL)], 1).status, 0);
});

test("Schritt semgrep ist rot und nennt Datei und Regel, wenn dieselbe Regel in einer anderen Datei trifft", () => {
  const lauf = semgrepSchritt([befund(DATEI, REGEL), befund("src/auth.js", REGEL, 42)], 1);
  assert.notEqual(lauf.status, 0);
  assert.match(lauf.ausgabe, new RegExp(`src/auth.js:42: ${REGEL}: Treffer`));
  assert.doesNotMatch(lauf.ausgabe, /bruecke-host/);
});

test("Schritt semgrep ist gruen ohne Befunde", () => {
  assert.equal(semgrepSchritt([], 0).status, 0);
});

test("Schritt semgrep ist rot, wenn semgrep selbst scheitert", () => {
  assert.notEqual(semgrepSchritt([], 2).status, 0);
});
