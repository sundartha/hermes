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

const befund = (path, check_id, line = AUSNAHME_ZEILE) => ({ path, check_id, start: { line }, extra: { message: "Treffer", lines: "requires login" } });

test("Die Ausnahme nennt den Zeileninhalt token === null", () => {
  const eintrag = pruefen.SEMGREP_AUSNAHMEN?.find((ausnahme) => ausnahme.datei === DATEI);
  assert.equal(eintrag?.zeile, "token === null", "der Eintrag fuer directive-synth.ts in SEMGREP_AUSNAHMEN nennt token === null");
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

const REGEX_REGEL = "ajinabraham.njsscan.dos.regex_dos.regex_dos";
const TOR_DATEI = "src/telephony/outbound-gates.ts";
const TOR_QUELLE = ["const a = 1;", "    if (!E164.test(to)) return { status: 400, grund: \"format\" };", "    const b = /x+/.test(to);"].join("\n");
const TOR_ZEILE = 2;
const ANDERE_TOR_ZEILE = 3;
const QUELLEN = { [TOR_DATEI]: TOR_QUELLE, [DATEI]: QUELLE, "src/begriffe/rufnummern.ts": TOR_QUELLE };
const liesJeDatei = (pfad) => QUELLEN[pfad] ?? TOR_QUELLE;

test("Ausnahme-Eintrag fuer das Format-Tor nennt Regel, Zeileninhalt und Grund", () => {
  const eintrag = pruefen.SEMGREP_AUSNAHMEN?.find((ausnahme) => ausnahme.datei === TOR_DATEI);
  assert.equal(eintrag?.regel, REGEX_REGEL, "Eintrag fuer outbound-gates.ts mit der Regel regex_dos");
  assert.equal(eintrag?.zeile, "E164.test(to)");
  assert.equal(eintrag?.grund, "Fehlalarm: Regex ohne verschachtelte Wiederholung, linear gemessen; vom Inhaber freigegeben am 14.12.2026 (#7915)");
});

test("regex_dos in outbound-gates.ts auf der Zeile E164.test(to) wird nicht gemeldet", () => {
  assert.deepEqual(pruefen.semgrepOhneAusnahme([befund(TOR_DATEI, REGEX_REGEL, TOR_ZEILE)], liesJeDatei), [], "regex_dos auf E164.test(to) im Format-Tor ist gefiltert");
});

test("regex_dos bleibt Befund auf anderer Zeile, in anderer Datei; andere Regel auf der Tor-Zeile bleibt Befund", () => {
  const echt = [
    befund(TOR_DATEI, REGEX_REGEL, ANDERE_TOR_ZEILE),
    befund("src/begriffe/rufnummern.ts", REGEX_REGEL, TOR_ZEILE),
    befund(TOR_DATEI, "javascript.lang.security.audit.eval", TOR_ZEILE),
  ];
  assert.deepEqual(pruefen.semgrepOhneAusnahme(echt, liesJeDatei), echt);
});

test("Die Eintraege kreuzen sich nicht: Timing-Regel im Tor und regex_dos in directive-synth.ts bleiben Befunde", () => {
  const quellen = { [TOR_DATEI]: `${TOR_QUELLE}\n  if (token === null) {`, [DATEI]: `${QUELLE}\n    if (!E164.test(to)) return;` };
  const lies = (pfad) => quellen[pfad];
  const TOKEN_ZEILE_IM_TOR = 4;
  const E164_ZEILE_IN_DIRECTIVE_SYNTH = 6;
  const echt = [
    befund(TOR_DATEI, REGEL, TOR_ZEILE),
    befund(TOR_DATEI, REGEL, TOKEN_ZEILE_IM_TOR),
    befund(DATEI, REGEX_REGEL, AUSNAHME_ZEILE),
    befund(DATEI, REGEX_REGEL, E164_ZEILE_IN_DIRECTIVE_SYNTH),
  ];
  assert.deepEqual(pruefen.semgrepOhneAusnahme(echt, lies), echt);
});

function semgrepSchrittMitTor(ergebnisse) {
  const ordner = mkdtempSync(join(tmpdir(), "semgrep-attrappe-"));
  const programm = join(ordner, "semgrep");
  const antwort = JSON.stringify({ results: ergebnisse, errors: [] });
  writeFileSync(programm, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1; exit 0; fi\nprintf '%s' '${antwort}'\nexit 1\n`);
  chmodSync(programm, 0o755);
  mkdirSync(join(ordner, "src/telephony"), { recursive: true });
  mkdirSync(join(ordner, "src/begriffe"), { recursive: true });
  writeFileSync(join(ordner, TOR_DATEI), TOR_QUELLE);
  writeFileSync(join(ordner, "src/begriffe/rufnummern.ts"), TOR_QUELLE);
  return spawnSync("node", [PRUEFEN, "semgrep", "--basis", "HEAD"], { encoding: "utf8", cwd: ordner, env: { ...process.env, PATH: `${ordner}:${process.env.PATH}` } });
}

test("Schritt semgrep ist gruen bei regex_dos auf der Tor-Zeile E164.test(to)", () => {
  assert.equal(semgrepSchrittMitTor([befund(TOR_DATEI, REGEX_REGEL, TOR_ZEILE)]).status, 0, "der Fehlalarm auf der Tor-Zeile haelt den Schritt nicht auf");
});

test("Schritt semgrep ist rot bei regex_dos in einer anderen Datei", () => {
  const lauf = semgrepSchrittMitTor([befund(TOR_DATEI, REGEX_REGEL, TOR_ZEILE), befund("src/begriffe/rufnummern.ts", REGEX_REGEL, TOR_ZEILE)]);
  assert.notEqual(lauf.status, 0);
  assert.match(lauf.stdout, new RegExp(`src/begriffe/rufnummern.ts:${TOR_ZEILE}: ${REGEX_REGEL}: Treffer`));
});

const POSTMESSAGE_REGEL = "javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration";
const BRUECKE_DATEI = "src/ui/widgets/gemeinsam/bruecke-host.ts";
const ANDERE_WIDGET_DATEI = "src/ui/widgets/gemeinsam/uebersetzung.ts";
const BRUECKE_QUELLE = ["const a = 1;", "  if (parent && typeof parent.postMessage === \"function\") parent.postMessage(message, \"*\");", "  root.parent.postMessage(antwort, \"*\");"].join("\n");
const BRUECKE_ZEILE = 2;
const ANDERE_BRUECKE_ZEILE = 3;
const BRUECKEN_QUELLEN = { [BRUECKE_DATEI]: BRUECKE_QUELLE, [ANDERE_WIDGET_DATEI]: BRUECKE_QUELLE, [TOR_DATEI]: BRUECKE_QUELLE, [DATEI]: BRUECKE_QUELLE };
const liesBruecke = (pfad) => BRUECKEN_QUELLEN[pfad];

test("Ausnahme-Eintrag fuer die Sendezeile der Bruecke nennt Regel, Zeileninhalt und Grund", () => {
  const eintrag = pruefen.SEMGREP_AUSNAHMEN?.find((ausnahme) => ausnahme.datei === BRUECKE_DATEI);
  assert.equal(eintrag?.regel, POSTMESSAGE_REGEL, "Eintrag fuer bruecke-host.ts mit der Regel wildcard-postmessage-configuration");
  assert.equal(eintrag?.zeile, 'parent.postMessage(message, "*")');
  assert.equal(eintrag?.grund, "Wortgleich aus widget-bind.js verschoben; der Host-Ursprung im Sandbox-Iframe ist unbekannt, die Nachrichten tragen nur das Protokoll der Karte; vom Inhaber freigegeben am 17.12.2026 (#8067), entfällt mit dem Umstieg auf ext-apps 2.x");
});

test("wildcard-postmessage in bruecke-host.ts auf der Zeile parent.postMessage(message, \"*\") wird nicht gemeldet", () => {
  assert.deepEqual(pruefen.semgrepOhneAusnahme([befund(BRUECKE_DATEI, POSTMESSAGE_REGEL, BRUECKE_ZEILE)], liesBruecke), [], "wildcard-postmessage auf der Sendezeile der Bruecke ist gefiltert");
});

test("wildcard-postmessage bleibt Befund auf anderer Zeile, in anderer Datei; andere Regeln auf der Sendezeile bleiben Befund", () => {
  const echt = [
    befund(BRUECKE_DATEI, POSTMESSAGE_REGEL, ANDERE_BRUECKE_ZEILE),
    befund(ANDERE_WIDGET_DATEI, POSTMESSAGE_REGEL, BRUECKE_ZEILE),
    befund(BRUECKE_DATEI, "javascript.lang.security.audit.eval", BRUECKE_ZEILE),
    befund(BRUECKE_DATEI, REGEL, BRUECKE_ZEILE),
    befund(BRUECKE_DATEI, REGEX_REGEL, BRUECKE_ZEILE),
  ];
  assert.deepEqual(pruefen.semgrepOhneAusnahme(echt, liesBruecke), echt);
});

test("Die Bruecken-Ausnahme kreuzt sich nicht mit den anderen Eintraegen: wildcard-postmessage im Tor und in directive-synth.ts bleibt Befund", () => {
  const echt = [befund(TOR_DATEI, POSTMESSAGE_REGEL, BRUECKE_ZEILE), befund(DATEI, POSTMESSAGE_REGEL, BRUECKE_ZEILE)];
  assert.deepEqual(pruefen.semgrepOhneAusnahme(echt, liesBruecke), echt);
});

function semgrepSchrittMitBruecke(ergebnisse) {
  const ordner = mkdtempSync(join(tmpdir(), "semgrep-attrappe-"));
  const programm = join(ordner, "semgrep");
  const antwort = JSON.stringify({ results: ergebnisse, errors: [] });
  writeFileSync(programm, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1; exit 0; fi\nprintf '%s' '${antwort}'\nexit 1\n`);
  chmodSync(programm, 0o755);
  mkdirSync(join(ordner, "src/ui/widgets/gemeinsam"), { recursive: true });
  writeFileSync(join(ordner, BRUECKE_DATEI), BRUECKE_QUELLE);
  writeFileSync(join(ordner, ANDERE_WIDGET_DATEI), BRUECKE_QUELLE);
  return spawnSync("node", [PRUEFEN, "semgrep", "--basis", "HEAD"], { encoding: "utf8", cwd: ordner, env: { ...process.env, PATH: `${ordner}:${process.env.PATH}` } });
}

test("Schritt semgrep ist gruen bei wildcard-postmessage auf der Sendezeile der Bruecke", () => {
  assert.equal(semgrepSchrittMitBruecke([befund(BRUECKE_DATEI, POSTMESSAGE_REGEL, BRUECKE_ZEILE)]).status, 0, "die freigegebene Sendezeile haelt den Schritt nicht auf");
});

test("Schritt semgrep ist rot bei wildcard-postmessage in einer anderen Widget-Datei", () => {
  const lauf = semgrepSchrittMitBruecke([befund(BRUECKE_DATEI, POSTMESSAGE_REGEL, BRUECKE_ZEILE), befund(ANDERE_WIDGET_DATEI, POSTMESSAGE_REGEL, BRUECKE_ZEILE)]);
  assert.notEqual(lauf.status, 0);
  assert.match(lauf.stdout, new RegExp(`${ANDERE_WIDGET_DATEI}:${BRUECKE_ZEILE}: ${POSTMESSAGE_REGEL}: Treffer`));
});
