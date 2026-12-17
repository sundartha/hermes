import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { seiteBauen } from "../../src/ui/registry.ts";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const ORDNER = "src/ui/widgets/call";
const MARKEN = ["/*__AUSSEHEN__*/", "<!--__CODE__-->"];
const PLATZHALTER = ["/*__HUD_CARD_CSS__*/", "/*__WING_CSS__*/", "<!--__I18N__-->", "<!--__WING_MARKUP__-->", "<!--__WING_ENGINE__-->"];
const ERLAUBTE_KOMMENTARE = /<!--(?: @dsCard .*| *__[A-Z0-9_]+__)-->/g;
const SKRIPT = /<script>\n([\s\S]*)\n<\/script>/;

function seiteAusDemOrdner() {
  for (const datei of ["geruest.html", "aussehen.css", "start.ts"]) assert.ok(existsSync(resolve(WURZEL, ORDNER, datei)), `${ORDNER}/${datei} gehört zur Anrufkarte`);
  let seite = null;
  assert.doesNotThrow(() => {
    seite = seiteBauen({ arbeitsordner: WURZEL, widget: "call" });
  }, `aus dem Ordner ${ORDNER} lässt sich die Anrufkarte bauen`);
  return seite;
}

test("Die Anrufkarte kommt aus ihrem Ordner, src/ui/widgets/call.html gibt es nicht mehr", () => {
  assert.equal(existsSync(resolve(WURZEL, "src/ui/widgets/call.html")), false, "src/ui/widgets/call.html ist gelöscht");
  seiteAusDemOrdner();
});

test("Das Gerüst der Anrufkarte trägt @dsCard in Zeile 1 und jeden Platzhalter genau einmal, aber keinen eigenen Code und keine Erklärung", () => {
  const ohneBuendel = seiteAusDemOrdner().replace(SKRIPT, "");
  assert.match(ohneBuendel.split("\n", 1)[0], /@dsCard/, "@dsCard steht in Zeile 1");
  assert.doesNotMatch(ohneBuendel, /<script/i, "neben dem Bündel steht kein Skript im Gerüst");
  for (const platzhalter of PLATZHALTER) assert.equal(ohneBuendel.split(platzhalter).length - 1, 1, `${platzhalter} steht genau einmal im Gerüst`);
  assert.equal(ohneBuendel.replace(ERLAUBTE_KOMMENTARE, "").includes("<!--"), false, "kein weiterer HTML-Kommentar im Gerüst");
});

test("Die ausgelieferte Anrufkarte trägt den Code aus ihrem Ordner direkt vor der Brücke und keine offene Marke", async () => {
  const [, code] = SKRIPT.exec(seiteAusDemOrdner());
  const karte = (await ausgelieferteWidgets()).call;
  assert.equal(kartenSkript(karte), code, "ausgeliefert wird das Bündel aus call/start.ts");
  for (const marke of [...MARKEN, ...PLATZHALTER]) assert.equal(karte.includes(marke), false, `${marke} ist ersetzt`);
});
