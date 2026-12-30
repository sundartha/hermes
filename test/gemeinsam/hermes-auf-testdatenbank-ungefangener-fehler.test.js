import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";

const HTTP_SERVICE_UNAVAILABLE = 503;
const SCHADEN_NACH_UNGEFANGENEM_FEHLER = "fehler";
const ZEITGRENZE_MS = 120_000;
const FEHLER_IM_LOG = /sonde wirft/;

const SONDE = [
  "const startzeile = /Hermes Gateway laeuft auf/;",
  "const schreiben = process.stdout.write;",
  "let geworfen = false;",
  "process.stdout.write = function (teil, ...rest) {",
  "  const ergebnis = schreiben.call(this, teil, ...rest);",
  "  if (!geworfen && startzeile.test(String(teil))) {",
  "    geworfen = true;",
  "    setTimeout(() => { throw new Error('sonde wirft'); }, 0);",
  "  }",
  "  return ergebnis;",
  "};",
].join("\n");

const SONDEN_UMGEBUNG = { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(SONDE)}` };

const exitCode = (hermes) => hermes.child.exitCode;

function fehlerImLogOderEnde(t, hermes) {
  const endeQuelle = new EventEmitter();
  hermes.child.once("close", () => endeQuelle.emit("aenderung", "ende"));
  return warteBis(t, { quellen: [hermes.ereignisse, endeQuelle] }, () => FEHLER_IM_LOG.test(hermes.stdout) || exitCode(hermes) !== null);
}

test("Bleibt im Betrieb ein Fehler ungefangen, läuft Hermes weiter und /healthz meldet den Schaden mit 503", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = await starteHermesAufTestdatenbank({ env: SONDEN_UMGEBUNG });
  t.after(() => hermes.stop());
  await fehlerImLogOderEnde(t, hermes);
  assert.equal(exitCode(hermes), null, `Hermes muss nach dem ungefangenen Fehler weiterlaufen, Ausgabe:\n${hermes.stdout}`);
  assert.match(hermes.stdout, FEHLER_IM_LOG, "das Log nennt den ungefangenen Fehler");
  const antwort = await abrufMitFrist(`${hermes.localUrl}/healthz`);
  assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE);
  assert.equal((await antwort.json()).schaden, SCHADEN_NACH_UNGEFANGENEM_FEHLER);
});
