import assert from "node:assert/strict";
import { test } from "node:test";

import { widgetSeite } from "../../src/ui/registry.ts";
import { ausgelieferteWidgets, skriptbloecke } from "./hilfe-7235-widgets.js";

const SKRIPTANFANG = /<script\b/g;
const PLATZHALTER = [
  "__I18N__",
  "__WING_ENGINE__",
  "__WING_CANVAS_MOUNT__",
  "__HUD_CARD_CSS__",
  "__WING_CSS__",
  "__WING_MARKUP__",
  "__AUSSEHEN__",
  "__CODE__",
];

const ausgeliefert = (await ausgelieferteWidgets()).calls;
const skripteIn = (html) => (html.match(SKRIPTANFANG) ?? []).length;

function geruestSeite() {
  try {
    return widgetSeite("calls");
  } catch (fehler) {
    return assert.fail(`widgetSeite("calls") baut die Seite aus src/ui/widgets/calls/ (geruest.html, aussehen.css, start.ts): ${String(fehler)}`);
  }
}

test("Anrufliste aus Quelldateien: widgetSeite(\"calls\") hat genau ein Skript, das Bündel aus calls/start.ts", () => {
  const seite = geruestSeite();
  assert.equal(skripteIn(seite), 1, "die gebaute Seite trägt genau ein <script>, das Bündel der Karte");
  assert.equal(skriptbloecke(seite).length, 1, "das eine Skript ist ein vollständiger Skriptblock");
});

test("Anrufliste aus Quelldateien: die ausgelieferte Seite hat zuerst das Bündel der Karte, zuletzt direkt vor </body> die Brücke", () => {
  const bloecke = skriptbloecke(ausgeliefert);
  assert.equal(skripteIn(ausgeliefert), 2, "die ausgelieferte Seite hat genau zwei Skriptblöcke: Bündel der Karte und Brücke");
  assert.equal(bloecke.length, 2, "beide Skripte sind vollständige Skriptblöcke");
  assert.equal(bloecke[0], skriptbloecke(geruestSeite())[0], "der erste Skriptblock ist das Bündel der Karte aus widgetSeite(\"calls\")");
  assert.ok(bloecke[1].includes("run(window)"), "der letzte Skriptblock ist die Brücke");
  assert.match(ausgeliefert, /<\/script>\s*<\/body>\s*<\/html>\s*$/, "die Brücke steht direkt vor </body>");
});

test("Anrufliste aus Quelldateien: kein Platzhalter bleibt stehen, die @dsCard-Zeile bleibt vorn, im <head> steht kein Skript", () => {
  assert.deepEqual(PLATZHALTER.filter((marke) => ausgeliefert.includes(marke)), [], "kein Platzhalter in der ausgelieferten Seite");
  assert.ok(ausgeliefert.startsWith("<!-- @dsCard"), "die Seite beginnt mit der @dsCard-Zeile");
  assert.equal(skripteIn(ausgeliefert.slice(0, ausgeliefert.indexOf("<body"))), 0, "im <head> steht kein Skript");
});
