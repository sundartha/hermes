import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import * as pruefen from "../../tools/pruefen.mjs";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const POSTMESSAGE_REGEL = "javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration";
const BRUECKE_DATEI = "src/ui/widgets/gemeinsam/bruecke-host.ts";
const ANDERE_WIDGET_DATEI = "src/ui/widgets/gemeinsam/uebersetzung.ts";
const BRUECKE_QUELLE = ["const a = 1;", "  if (parent && typeof parent.postMessage === \"function\") parent.postMessage(message, \"*\");", "  root.parent.postMessage(antwort, \"*\");"].join("\n");
const BRUECKE_ZEILE = 2;
const ANDERE_BRUECKE_ZEILE = 3;
const ZEILE_HINTER_DATEIENDE = 50;
const BRUECKEN_QUELLEN = { [BRUECKE_DATEI]: BRUECKE_QUELLE, [ANDERE_WIDGET_DATEI]: BRUECKE_QUELLE };
const liesBruecke = (pfad) => BRUECKEN_QUELLEN[pfad];

const befund = (path, check_id, line = BRUECKE_ZEILE) => ({ path, check_id, start: { line }, extra: { message: "Treffer", lines: "requires login" } });

test("Befund hinter dem Dateiende bleibt Befund", () => {
  const echt = [befund(BRUECKE_DATEI, POSTMESSAGE_REGEL, ZEILE_HINTER_DATEIENDE)];
  assert.deepEqual(pruefen.semgrepOhneAusnahme(echt, liesBruecke), echt);
});

test("Nicht lesbare Datei bleibt Befund", () => {
  const echt = [befund(BRUECKE_DATEI, POSTMESSAGE_REGEL)];
  const unlesbar = () => {
    throw new Error("ENOENT");
  };
  assert.deepEqual(pruefen.semgrepOhneAusnahme(echt, unlesbar), echt);
});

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
  ];
  assert.deepEqual(pruefen.semgrepOhneAusnahme(echt, liesBruecke), echt);
});

function semgrepSchrittMitBruecke(ergebnisse, umgebung = {}) {
  const ordner = mkdtempSync(join(tmpdir(), "semgrep-attrappe-"));
  const programm = join(ordner, "semgrep");
  const antwort = JSON.stringify({ results: ergebnisse, errors: [] });
  writeFileSync(programm, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1; exit 0; fi\nprintf '%s' '${antwort}'\nexit 1\n`);
  chmodSync(programm, 0o755);
  mkdirSync(join(ordner, "src/ui/widgets/gemeinsam"), { recursive: true });
  writeFileSync(join(ordner, BRUECKE_DATEI), BRUECKE_QUELLE);
  writeFileSync(join(ordner, ANDERE_WIDGET_DATEI), BRUECKE_QUELLE);
  return spawnSync("node", [PRUEFEN, "semgrep", "--basis", "HEAD"], { encoding: "utf8", cwd: ordner, env: { ...process.env, SEMGREP_OHNE_AUSNAHMEN: undefined, ...umgebung, PATH: `${ordner}:${process.env.PATH}` } });
}

test("Schritt semgrep ist gruen bei wildcard-postmessage auf der Sendezeile der Bruecke", () => {
  assert.equal(semgrepSchrittMitBruecke([befund(BRUECKE_DATEI, POSTMESSAGE_REGEL, BRUECKE_ZEILE)]).status, 0, "die freigegebene Sendezeile haelt den Schritt nicht auf");
});

test("Schritt semgrep ist rot bei wildcard-postmessage in einer anderen Widget-Datei", () => {
  const lauf = semgrepSchrittMitBruecke([befund(BRUECKE_DATEI, POSTMESSAGE_REGEL, BRUECKE_ZEILE), befund(ANDERE_WIDGET_DATEI, POSTMESSAGE_REGEL, BRUECKE_ZEILE)]);
  assert.notEqual(lauf.status, 0);
  assert.match(lauf.stdout, new RegExp(`${ANDERE_WIDGET_DATEI}:${BRUECKE_ZEILE}: ${POSTMESSAGE_REGEL}: Treffer`));
});

test("Schritt semgrep ist rot bei wildcard-postmessage auf anderer Zeile der Bruecke", () => {
  const lauf = semgrepSchrittMitBruecke([befund(BRUECKE_DATEI, POSTMESSAGE_REGEL, ANDERE_BRUECKE_ZEILE)]);
  assert.notEqual(lauf.status, 0);
  assert.match(lauf.stdout, new RegExp(`${BRUECKE_DATEI}:${ANDERE_BRUECKE_ZEILE}: ${POSTMESSAGE_REGEL}: Treffer`));
});

test("Schritt semgrep meldet mit SEMGREP_OHNE_AUSNAHMEN=1 auch den Befund auf der freigegebenen Sendezeile der Bruecke", () => {
  const lauf = semgrepSchrittMitBruecke([befund(BRUECKE_DATEI, POSTMESSAGE_REGEL, BRUECKE_ZEILE)], { SEMGREP_OHNE_AUSNAHMEN: "1" });
  assert.notEqual(lauf.status, 0, "ohne Ausnahmeliste haelt der Befund auf der Sendezeile den Schritt auf");
  assert.match(lauf.stdout, new RegExp(`${BRUECKE_DATEI}:${BRUECKE_ZEILE}: ${POSTMESSAGE_REGEL}: Treffer`));
});

test("Schritt semgrep filtert den Befund auf der Sendezeile der Bruecke, wenn SEMGREP_OHNE_AUSNAHMEN nicht 1 ist", () => {
  assert.equal(semgrepSchrittMitBruecke([befund(BRUECKE_DATEI, POSTMESSAGE_REGEL, BRUECKE_ZEILE)], { SEMGREP_OHNE_AUSNAHMEN: "" }).status, 0, "nur der Wert 1 schaltet die Ausnahmeliste ab");
});
