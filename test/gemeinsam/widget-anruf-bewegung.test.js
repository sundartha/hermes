import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufkarteMitFluegel } from "../helpers/anrufkarte-fluegel.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { LAUFENDE_ANIMATIONEN, OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const ANRUF = (await ausgelieferteWidgets()).call;
const SKRIPT = kartenSkript(ANRUF);
const BILDER = 6;
const ANSTOSS = "[data-wing-nudge]";
const chrome = findChrome();
const IM_BROWSER = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const STATUS = ["dialing", "in_progress", "completed", "failed", "cancelled"];
const ANGESTOSSEN = `(doc) => doc.querySelector("${ANSTOSS}").getAnimations()
  .some((lauf) => lauf.playState === "running" && lauf.effect.getComputedTiming().iterations === Infinity)`;

async function jeStatus(bewegung, messung) {
  const faelle = STATUS.map((status) => ({ html: ANRUF, breite: 420, bewegung, werkzeugergebnis: { structuredContent: { call_id: "c1", status } } }));
  const gemessen = await zeigeKarten(chrome, faelle, messung);
  return Object.fromEntries(STATUS.map((status, i) => [status, gemessen[i]]));
}

test("Der Flügel wird regelmäßig angestoßen, solange gewählt wird, und sonst nicht", IM_BROWSER, async () => {
  assert.deepEqual(await jeStatus("no-preference", ANGESTOSSEN), { dialing: true, in_progress: false, completed: false, failed: false, cancelled: false });
});

test("Wer reduzierte Bewegung eingestellt hat, sieht auf der Anrufkarte in keinem Status eine Animation", IM_BROWSER, async () => {
  const normal = await jeStatus("no-preference", LAUFENDE_ANIMATIONEN);
  for (const status of STATUS) assert.ok(normal[status].length > 0, `${status}: ohne die Einstellung bewegt sich die Karte, sonst misst dieser Fall nichts`);
  assert.deepEqual(await jeStatus("reduce", LAUFENDE_ANIMATIONEN), Object.fromEntries(STATUS.map((status) => [status, []])));
});

test("Ein Anstoß lässt den Flügel beim Wählen neu ausholen, wie am Anfang des Wählens", () => {
  const [ruhig, angestossen, neuGewaehlt] = [1, 2, 3].map(() => {
    const karte = anrufkarteMitFluegel(SKRIPT);
    karte.fluegel.bilder(BILDER);
    return karte;
  });
  angestossen.hole(ANSTOSS).loeseAus("animationiteration");
  neuGewaehlt.melde("in_progress");
  neuGewaehlt.melde("dialing");

  const danach = angestossen.fluegel.bilder(BILDER);
  assert.equal(danach.length, BILDER, "der Flügel zeichnet nach dem Anstoß weiter");
  assert.deepEqual(danach, neuGewaehlt.fluegel.bilder(BILDER), "der Flügel schlägt wie bei einem neu begonnenen Wählen");
  assert.notDeepEqual(danach, ruhig.fluegel.bilder(BILDER), "ohne Anstoß wäre der Schlag schon weiter");
});

test("Ohne Flügel-Engine bleibt der Anstoß ohne Wirkung und ohne Fehler", () => {
  const { hole, fluegel } = anrufkarteMitFluegel(SKRIPT, { zeichenflaeche: false });
  assert.doesNotThrow(() => hole(ANSTOSS).loeseAus("animationiteration"));
  assert.deepEqual(fluegel.bilder(BILDER), []);
});
