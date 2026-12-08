import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufPglite } from "../pg-helpers.js";
import { warteAufEreignis } from "../helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";

const HTTP_DIENST_NICHT_VERFUEGBAR = 503;
const SCHADEN_NACH_UNGEFANGENEM_FEHLER = "fehler";
const AUSGABE_FRIST_MS = 15_000;
const EXIT_TESTRAHMEN_UNGEFANGEN = 7;
const GUARD_ZEILE = /\[guard\] uncaughtException:.*sonde wirft/;
const TESTRAHMEN_MELDUNG = /# Subtest|^not ok |^TAP version|# fail \d|ERR_TEST_FAILURE|unhandled error was caught after test|\[ERR_TEST/m;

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

async function mitWerfenderSonde(aktion) {
  const hermes = await starteHermesAufPglite({ env: SONDEN_UMGEBUNG });
  try {
    return await aktion(hermes);
  } finally {
    await hermes.stop();
  }
}

const exitCode = (hermes) => hermes.child.exitCode;

test("Hermes auf pglite: ungefangener Fehler nach dem Start landet bei process-guards, das Kind laeuft weiter", async () => {
  await mitWerfenderSonde(async (hermes) => {
    await warteAufEreignis([hermes.ereignisse], () => GUARD_ZEILE.test(hermes.stdout) || exitCode(hermes) !== null, {
      timeoutMs: AUSGABE_FRIST_MS,
    }).catch(() => {});
    assert.notEqual(
      exitCode(hermes),
      EXIT_TESTRAHMEN_UNGEFANGEN,
      `das Kind darf beim ungefangenen Fehler nicht mit Exit 7 des Testrahmens enden, Ausgabe:\n${hermes.stdout}`,
    );
    assert.match(
      hermes.stdout,
      GUARD_ZEILE,
      "die Ausgabe des Kinds muss die Zeile von process-guards mit der Meldung des geworfenen Fehlers enthalten",
    );
    assert.equal(exitCode(hermes), null, "das Kind muss nach dem ungefangenen Fehler weiterlaufen");
    const antwort = await abrufMitFrist(`${hermes.localUrl}/healthz`);
    assert.equal(
      antwort.status,
      HTTP_DIENST_NICHT_VERFUEGBAR,
      "das Kind muss nach dem ungefangenen Fehler /healthz beantworten und wie in Produktion den Schaden melden",
    );
    const koerper = await antwort.json();
    assert.equal(koerper.schaden, SCHADEN_NACH_UNGEFANGENEM_FEHLER, "healthz muss den Schaden des ungefangenen Fehlers nennen");
  });
});

test("Hermes auf pglite: nach stop() steht keine Meldung des Testrahmens in der Ausgabe des Kinds", async () => {
  let ausgabe = "";
  await mitWerfenderSonde(async (hermes) => {
    await warteAufEreignis([hermes.ereignisse], () => GUARD_ZEILE.test(hermes.stdout) || exitCode(hermes) !== null, {
      timeoutMs: AUSGABE_FRIST_MS,
    }).catch(() => {});
    await hermes.stop();
    ausgabe = hermes.stdout;
  });
  assert.doesNotMatch(ausgabe, TESTRAHMEN_MELDUNG, `das Kind darf beim Beenden keine Meldung des Testrahmens ausgeben, Ausgabe:\n${ausgabe}`);
});
