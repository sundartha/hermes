import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { importNachUmgebung } from "./umgebung-import.js";

test("Nach neustart() ist der erste Hermes-Prozess beendet, und ein anderer läuft", async (t) => {
  const erste = await starteHermesAufTestdatenbank();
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
