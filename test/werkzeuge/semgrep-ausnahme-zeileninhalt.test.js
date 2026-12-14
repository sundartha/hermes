import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import * as pruefen from "../../tools/pruefen.mjs";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const REGEL = "ajinabraham.njsscan.crypto.timing_attack_node.node_timing_attack";
const DATEI = "src/tts/directive-synth.ts";

const QUELLE = ["const a = 1;", "  const token = await ablegen;", "  if (token === null) {", "  ttsStore.put(a);", "  return token;"].join("\n");
const AUSNAHME_ZEILE = 3;
const ANDERE_ZEILE = 4;
const lies = () => QUELLE;

const REGEX_REGEL = "ajinabraham.njsscan.dos.regex_dos.regex_dos";
const TOR_DATEI = "src/telephony/outbound-gates.ts";
const TOR_QUELLE = ["if (denied) return denied;", "if (!E164.test(to)) return formatFehler;", "if (token === null) return;", "return MUSTER.test(to);"].join("\n");
const TOR_ZEILE = 2;
const TOR_TOKEN_ZEILE = 3;
const TOR_ANDERE_ZEILE = 4;
const liesTor = () => TOR_QUELLE;

const befund = (path, check_id, line = AUSNAHME_ZEILE) => ({ path, check_id, start: { line }, extra: { message: "Treffer", lines: "requires login" } });

test("Die Ausnahme nennt den Zeileninhalt token === null", () => {
  const ausnahme = pruefen.SEMGREP_AUSNAHMEN?.find(({ datei }) => datei === DATEI);
  assert.equal(ausnahme?.zeile, "token === null", "die Ausnahme der Ablage-Datei gilt nur fuer die Zeile token === null");
});

test("Befund auf der Zeile token === null wird nicht gemeldet, auch wenn extra.lines nur requires login enthaelt", () => {
  assert.deepEqual(pruefen.semgrepOhneAusnahme([befund(DATEI, REGEL)], lies), []);
});

test("Dieselbe Regel in derselben Datei auf einer anderen Zeile bleibt Befund", () => {
  const echt = [befund(DATEI, REGEL, ANDERE_ZEILE)];
  assert.deepEqual(pruefen.semgrepOhneAusnahme(echt, lies), echt);
});

test("Befund hinter dem Dateiende bleibt Befund", () => {
  const echt = [befund(DATEI, REGEL, 50)];
  assert.deepEqual(pruefen.semgrepOhneAusnahme(echt, lies), echt);
});

test("Nicht lesbare Datei bleibt Befund", () => {
  const echt = [befund(DATEI, REGEL)];
  const unlesbar = () => {
    throw new Error("ENOENT");
  };
  assert.deepEqual(pruefen.semgrepOhneAusnahme(echt, unlesbar), echt);
});

test("Andere Datei oder andere Regel auf der Ausnahme-Zeile bleibt Befund", () => {
  const andere = [befund("src/auth.js", REGEL), befund(DATEI, "javascript.lang.security.audit.eval")];
  assert.deepEqual(pruefen.semgrepOhneAusnahme(andere, lies), andere);
});

function semgrepSchritt(ergebnisse) {
  const ordner = mkdtempSync(join(tmpdir(), "semgrep-attrappe-"));
  const programm = join(ordner, "semgrep");
  const antwort = JSON.stringify({ results: ergebnisse, errors: [] });
  writeFileSync(programm, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1; exit 0; fi\nprintf '%s' '${antwort}'\nexit 1\n`);
  chmodSync(programm, 0o755);
  mkdirSync(join(ordner, "src/tts"), { recursive: true });
  writeFileSync(join(ordner, DATEI), QUELLE);
  mkdirSync(join(ordner, "src/telephony"), { recursive: true });
  writeFileSync(join(ordner, TOR_DATEI), TOR_QUELLE);
  return spawnSync("node", [PRUEFEN, "semgrep", "--basis", "HEAD"], { encoding: "utf8", cwd: ordner, env: { ...process.env, PATH: `${ordner}:${process.env.PATH}` } });
}

test("Schritt semgrep ist rot bei Timing-Befund auf anderer Zeile", () => {
  const lauf = semgrepSchritt([befund(DATEI, REGEL, ANDERE_ZEILE)]);
  assert.notEqual(lauf.status, 0);
  assert.match(lauf.stdout, new RegExp(`${DATEI}:${ANDERE_ZEILE}: ${REGEL}: Treffer`));
});

test("Schritt semgrep ist gruen bei Befund auf der Zeile token === null", () => {
  assert.equal(semgrepSchritt([befund(DATEI, REGEL)]).status, 0);
});

const torBefund = befund(TOR_DATEI, REGEX_REGEL, TOR_ZEILE);

test("regex_dos auf der Zeile E164.test(to) im Anrufstart-Tor wird nicht gemeldet", () => {
  assert.deepEqual(pruefen.semgrepOhneAusnahme([torBefund], liesTor), [], "der freigegebene Fehlalarm am Format-Tor wird gefiltert");
});

test("regex_dos bleibt Befund auf jeder anderen Zeile des Anrufstart-Tors und in jeder anderen Datei", () => {
  const echt = [
    befund(TOR_DATEI, REGEX_REGEL, TOR_ANDERE_ZEILE),
    befund("src/begriffe/rufnummern.ts", REGEX_REGEL, TOR_ZEILE),
    befund("src/boot-guard.ts", REGEX_REGEL, TOR_ZEILE),
  ];
  assert.deepEqual(pruefen.semgrepOhneAusnahme([torBefund, ...echt], liesTor), echt, "nur der Befund auf der Tor-Zeile faellt weg");
});

test("Jede andere Regel auf der Zeile E164.test(to) im Anrufstart-Tor bleibt Befund", () => {
  const echt = [
    befund(TOR_DATEI, "javascript.lang.security.audit.eval", TOR_ZEILE),
    befund(TOR_DATEI, `${REGEX_REGEL}.zwei`, TOR_ZEILE),
  ];
  assert.deepEqual(pruefen.semgrepOhneAusnahme([torBefund, ...echt], liesTor), echt, "nur regex_dos faellt auf der Tor-Zeile weg");
});

test("Die Ausnahmen kreuzen sich nicht: Datei, Regel und Zeile muessen aus demselben Eintrag stammen", () => {
  const echt = [
    befund(TOR_DATEI, REGEL, TOR_ZEILE),
    befund(TOR_DATEI, REGEL, TOR_TOKEN_ZEILE),
    befund(TOR_DATEI, REGEX_REGEL, TOR_TOKEN_ZEILE),
    befund(DATEI, REGEX_REGEL, TOR_ZEILE),
    befund(DATEI, REGEX_REGEL, TOR_TOKEN_ZEILE),
    befund(DATEI, REGEL, TOR_ZEILE),
  ];
  assert.deepEqual(pruefen.semgrepOhneAusnahme([torBefund, ...echt], liesTor), echt, "gemischte Treffer aus zwei Eintraegen bleiben Befunde");
});

test("Schritt semgrep ist gruen bei regex_dos auf der Zeile E164.test(to) im Anrufstart-Tor", () => {
  assert.equal(semgrepSchritt([torBefund]).status, 0, "der freigegebene Fehlalarm haelt den Schritt nicht auf");
});

test("Schritt semgrep ist rot und nennt nur den echten Befund, wenn regex_dos auch woanders trifft", () => {
  const lauf = semgrepSchritt([torBefund, befund("src/begriffe/rufnummern.ts", REGEX_REGEL, 5)]);
  assert.notEqual(lauf.status, 0);
  assert.match(lauf.stdout, new RegExp(`src/begriffe/rufnummern.ts:5: ${REGEX_REGEL}: Treffer`));
  assert.doesNotMatch(lauf.stdout, /outbound-gates/, "die Tor-Zeile wird nicht als Befund genannt");
});
