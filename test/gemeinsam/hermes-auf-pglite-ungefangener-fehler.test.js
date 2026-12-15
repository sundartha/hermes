import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { starteHermesAufPglite, warteBis } from "../pg-helpers.js";
import { aufraeumenVormerken, neuePglite } from "../pglite-helfer.js";
import { abrufMitFrist } from "./antwortfrist.mjs";

const HTTP_SERVICE_UNAVAILABLE = 503;
const SCHADEN_NACH_UNGEFANGENEM_FEHLER = "fehler";
const ZEITGRENZE_MS = 120_000;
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

function guardZeileOderEnde(t, hermes) {
  const endeQuelle = new EventEmitter();
  hermes.child.once("close", () => endeQuelle.emit("aenderung", "ende"));
  return warteBis(t, { quellen: [hermes.ereignisse, endeQuelle] }, () => GUARD_ZEILE.test(hermes.stdout) || exitCode(hermes) !== null);
}

test("Hermes auf pglite: ungefangener Fehler nach dem Start landet bei process-guards, das Kind laeuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitWerfenderSonde(async (hermes) => {
    await guardZeileOderEnde(t, hermes);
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
      HTTP_SERVICE_UNAVAILABLE,
      "das Kind muss nach dem ungefangenen Fehler /healthz wie in Produktion mit 503 beantworten",
    );
    const koerper = await antwort.json();
    assert.equal(koerper.schaden, SCHADEN_NACH_UNGEFANGENEM_FEHLER, "healthz muss den gemeldeten Schaden des ungefangenen Fehlers nennen");
  });
});

test("Hermes auf pglite: nach stop() steht keine Meldung des Testrahmens in der Ausgabe des Kinds", { timeout: ZEITGRENZE_MS }, async (t) => {
  let ausgabe = "";
  await mitWerfenderSonde(async (hermes) => {
    await guardZeileOderEnde(t, hermes);
    await hermes.stop();
    ausgabe = hermes.stdout;
  });
  assert.doesNotMatch(ausgabe, TESTRAHMEN_MELDUNG, `das Kind darf beim Beenden keine Meldung des Testrahmens ausgeben, Ausgabe:\n${ausgabe}`);
});

const vorgemerkt = {};

test("pglite im Testprozess: Instanzen werden im Testlauf geoeffnet und eine Abfrage bleibt offen", async () => {
  vorgemerkt.ausNeuePglite = await neuePglite();
  const { rows } = await vorgemerkt.ausNeuePglite.query("SELECT 1 AS eins");
  assert.equal(rows[0].eins, 1);
  vorgemerkt.ausAufraeumenVormerken = await aufraeumenVormerken()(await vorgemerkt.ausNeuePglite.dumpDataDir("none"));
  vorgemerkt.offeneAbfrage = vorgemerkt.ausAufraeumenVormerken.query("SELECT pg_sleep(0.2)");
});

test("pglite im Testprozess: nach den after-Haken des vorigen Tests sind beide Instanzen geschlossen", async () => {
  await vorgemerkt.offeneAbfrage;
  assert.equal(vorgemerkt.ausNeuePglite.closed, true, "die Instanz aus neuePglite() muss nach den after-Haken geschlossen sein");
  assert.equal(
    vorgemerkt.ausAufraeumenVormerken.closed,
    true,
    "die Instanz aus aufraeumenVormerken() muss nach den after-Haken geschlossen sein",
  );
});

const FRIST_DIREKTER_LAUF_MS = 30_000;
const PGLITE_HELFER = new URL("../pglite-helfer.js", import.meta.url).href;

const DIREKT_GESTARTETE_TESTDATEI = [
  'import { test } from "node:test";',
  `import { neuePglite } from ${JSON.stringify(PGLITE_HELFER)};`,
  "let offen;",
  'test("laesst eine pglite-Instanz offen", async () => { offen = await neuePglite(); });',
  'process.on("exit", () => process.stdout.write(`\\npglite-geschlossen=${offen?.closed}\\n`));',
].join("\n");

function direktOhneTestrahmenStarten(datei) {
  const umgebung = { ...process.env, NODE_ENV: "test" };
  delete umgebung.NODE_TEST_CONTEXT;
  const kind = spawn(process.execPath, ["--test-reporter=tap", datei], { env: umgebung, timeout: FRIST_DIREKTER_LAUF_MS });
  let ausgabe = "";
  kind.stdout.setEncoding("utf8");
  kind.stdout.on("data", (stueck) => {
    ausgabe += stueck;
  });
  kind.stderr.resume();
  return new Promise((resolve, reject) => {
    kind.on("error", reject);
    kind.on("exit", (code, signal) => resolve({ code, signal, ausgabe }));
  });
}

test("pglite ohne --test und ohne NODE_TEST_CONTEXT: die Testdatei endet von selbst mit Exit 0 und schliesst die offene Instanz", async (t) => {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-pglite-direkt-"));
  t.after(() => fs.rmSync(ordner, { recursive: true, force: true }));
  const datei = path.join(ordner, "laesst-pglite-offen.test.mjs");
  fs.writeFileSync(datei, DIREKT_GESTARTETE_TESTDATEI);
  const { code, signal, ausgabe } = await direktOhneTestrahmenStarten(datei);
  assert.equal(signal, null, `die direkt gestartete Testdatei muss von selbst enden, nicht durch Abbruch, Ausgabe:\n${ausgabe}`);
  assert.equal(code, 0, `die direkt gestartete Testdatei muss mit Exit 0 enden, Ausgabe:\n${ausgabe}`);
  assert.match(ausgabe, /pglite-geschlossen=true/, `die offene Instanz muss nach dem Lauf geschlossen sein, Ausgabe:\n${ausgabe}`);
});
