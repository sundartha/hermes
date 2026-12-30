import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";

const HTTP_SERVICE_UNAVAILABLE = 503;
const ZEITGRENZE_MS = 120_000;
const FEHLER_ABGEFANGEN = /\[guard\] uncaughtException:.*ENOBUFS sonde/;

const SONDE = [
  "import http from 'node:http';",
  "const lauschen = http.Server.prototype.listen;",
  "let webserver;",
  "http.Server.prototype.listen = function (...args) {",
  "  webserver = this;",
  "  return lauschen.apply(this, args);",
  "};",
  "const schreiben = process.stdout.write;",
  "let ausgeloest = false;",
  "process.stdout.write = function (teil, ...rest) {",
  "  const ergebnis = schreiben.call(this, teil, ...rest);",
  "  if (!ausgeloest && /Hermes Gateway laeuft auf/.test(String(teil))) {",
  "    ausgeloest = true;",
  "    setTimeout(() => webserver.emit('error', new Error('accept ENOBUFS sonde')), 0);",
  "  }",
  "  return ergebnis;",
  "};",
].join("\n");

test("Meldet der Webserver nach dem Start einen Fehler, laeuft Hermes weiter und /healthz nennt den Schaden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = await starteHermesAufTestdatenbank({ env: { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(SONDE)}` } });
  try {
    const prozessende = new EventEmitter();
    hermes.child.once("close", () => prozessende.emit("aenderung"));
    const pruefeLaeuft = () => assert.equal(hermes.child.exitCode, null, `Hermes muss nach dem Serverfehler weiterlaufen, Ausgabe:\n${hermes.stdout}`);

    await warteBis(t, { quellen: [hermes.ereignisse, prozessende] }, () => FEHLER_ABGEFANGEN.test(hermes.stdout) || hermes.child.exitCode !== null);

    pruefeLaeuft();
    const antwort = await abrufMitFrist(`${hermes.localUrl}/healthz`);
    const { schaden } = await antwort.json();
    assert.equal(antwort.status, HTTP_SERVICE_UNAVAILABLE, "/healthz muss den Serverfehler mit 503 melden");
    assert.equal(schaden, "fehler", "/healthz muss den Schaden des Serverfehlers nennen");
    pruefeLaeuft();
  } finally {
    await hermes.stop();
  }
});
