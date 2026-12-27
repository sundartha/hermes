import assert from "node:assert/strict";
import { test } from "node:test";

import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { LAUFENDE_ANIMATIONEN, OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const ANRUF = (await ausgelieferteWidgets()).call;
const chrome = findChrome();
const IM_BROWSER = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const STATUS = ["dialing", "in_progress", "completed", "failed", "cancelled"];

async function jeStatus(bewegung, messung) {
  const faelle = STATUS.map((status) => ({ html: ANRUF, breite: 420, bewegung, werkzeugergebnis: { structuredContent: { call_id: "c1", status } } }));
  const gemessen = await zeigeKarten(chrome, faelle, messung);
  return Object.fromEntries(STATUS.map((status, i) => [status, gemessen[i]]));
}

test("Wer reduzierte Bewegung eingestellt hat, sieht auf der Anrufkarte in keinem Status eine Animation", IM_BROWSER, async () => {
  const normal = await jeStatus("no-preference", LAUFENDE_ANIMATIONEN);
  for (const status of STATUS) assert.ok(normal[status].length > 0, `${status}: ohne die Einstellung bewegt sich die Karte, sonst misst dieser Fall nichts`);
  assert.deepEqual(await jeStatus("reduce", LAUFENDE_ANIMATIONEN), Object.fromEntries(STATUS.map((status) => [status, []])));
});
