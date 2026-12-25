import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { anspruchsabschnitteErkannt } from "../anrufe/anspruchsverbindung-abschnitt.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { importNachUmgebung } from "./umgebung-import.js";

const ANSPRUCH = "UPDATE call SET el_nachlauf_started_at = now()";
const TAKT = "WITH kandidaten AS (SELECT 1)";
const ZEITGRENZE = "SELECT set_config('statement_timeout', '5s', true)";
const UNBEKANNT = "SELECT pg_try_advisory_xact_lock(7)";

function mitschnittAus(verbindungen, geschlossen = []) {
  return {
    verbindungen: () => verbindungen,
    geschlossen: () => verbindungen.map((_anweisungen, nr) => geschlossen.includes(nr)),
    warteBis: async (_t, bedingung) => assert.ok(bedingung(), "die Einordnung wartet noch auf eine Verbindung"),
  };
}

test("Eine Anspruchsverbindung bleibt eine, auch wenn sie nach ihrem ROLLBACK noch eine Takt-Anweisung sendet", async (t) => {
  const mitschnitt = mitschnittAus([["BEGIN", ZEITGRENZE, ANSPRUCH, "ROLLBACK", TAKT], ["BEGIN", TAKT]]);
  assert.deepEqual(await anspruchsabschnitteErkannt(t, mitschnitt, { vorher: [1, 1], gehalten: [0, 1] }), [0]);
});

test("Eine gehaltene Verbindung, die nur Unbekanntes und dann COMMIT sendet, zählt nicht als Anspruchsverbindung", async (t) => {
  const mitschnitt = mitschnittAus([["BEGIN", UNBEKANNT, "COMMIT"]]);
  assert.deepEqual(await anspruchsabschnitteErkannt(t, mitschnitt, { vorher: [1], gehalten: [0] }), []);
});

test("Wird eine gehaltene Verbindung ohne COMMIT oder ROLLBACK geschlossen, endet die Einordnung mit einem Fehler, der sie nennt", async (t) => {
  const mitschnitt = mitschnittAus([["BEGIN", TAKT], ["BEGIN", UNBEKANNT]], [1]);
  await assert.rejects(anspruchsabschnitteErkannt(t, mitschnitt, { vorher: [1, 1], gehalten: [0, 1] }), (fehler) => {
    assert.match(fehler.message, /geschlossen/);
    assert.ok(fehler.message.includes('"nr":1') && fehler.message.includes(UNBEKANNT), `die Meldung nennt die Verbindung und ihre Anweisungen: ${fehler.message}`);
    return true;
  });
});

test("Nach neustart() ist der erste Hermes-Prozess beendet, und ein anderer läuft", async (t) => {
  const erste = await starteHermesAufPglite();
  t.after(() => erste.stop());
  const zweite = await erste.neustart();
  t.after(() => zweite.stop());
  assert.notEqual(erste.child.exitCode ?? erste.child.signalCode, null, "der erste Prozess ist beendet");
  assert.equal(zweite.child.exitCode ?? zweite.child.signalCode, null, "der zweite Prozess läuft");
  assert.notEqual(zweite.child.pid, erste.child.pid);
});

test("Ist src/config.ts schon an ein anderes DATA_DIR gebunden, wirft importNachUmgebung und nennt das gewollte Verzeichnis", async (t) => {
  await import("../../src/config.ts");
  const bisher = process.env.DATA_DIR;
  const gewollt = fs.mkdtempSync(path.join(os.tmpdir(), "testhelfer-proben-"));
  t.after(() => {
    if (bisher === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = bisher;
    fs.rmSync(gewollt, { recursive: true, force: true });
  });
  await assert.rejects(importNachUmgebung({ DATA_DIR: gewollt }), (fehler) => {
    assert.ok(fehler.message.includes(gewollt), `die Meldung nennt das gewollte Verzeichnis: ${fehler.message}`);
    return true;
  });
});
