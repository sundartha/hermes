import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { seiteBauen } from "../../src/ui/registry.ts";
import { ausgelieferteWidgets, kartenSkript, skriptbloecke } from "./hilfe-7235-widgets.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const ORDNER = "src/ui/widgets/call";
const MARKEN = ["/*__AUSSEHEN__*/", "<!--__CODE__-->"];
const PLATZHALTER = ["/*__HUD_CARD_CSS__*/", "/*__WING_CSS__*/", "<!--__WING_MARKUP__-->"];
const ENTFALLENE_PLATZHALTER = ["<!--__I18N__-->", "<!--__WING_ENGINE__-->"];
const GEMEINSAME_WERTE = [
  ["METHOD_TOOL_RESULT", "ui/notifications/tool-result", "gemeinsam/nachrichten.ts"],
  ["UI_READY_FLAG", "__hermesUiReady", "gemeinsam/bruecke-host.ts"],
  ["UI_READY_EVENT", "hermes:ui-ready", "gemeinsam/bruecke-host.ts"],
];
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
  for (const platzhalter of ENTFALLENE_PLATZHALTER) assert.equal(ohneBuendel.includes(platzhalter), false, `${platzhalter} steht nicht mehr im Gerüst, die Karte bringt Übersetzung und Flügel-Engine in ihrem Bündel mit`);
  assert.equal(ohneBuendel.replace(ERLAUBTE_KOMMENTARE, "").includes("<!--"), false, "kein weiterer HTML-Kommentar im Gerüst");
});

test("Die ausgelieferte Anrufkarte trägt den Code aus ihrem Ordner direkt vor der Brücke und keine offene Marke", async () => {
  const [, code] = SKRIPT.exec(seiteAusDemOrdner());
  const karte = (await ausgelieferteWidgets()).call;
  assert.equal(kartenSkript(karte), code, "ausgeliefert wird das Bündel aus call/start.ts");
  for (const marke of [...MARKEN, ...PLATZHALTER, ...ENTFALLENE_PLATZHALTER]) assert.equal(karte.includes(marke), false, `${marke} ist ersetzt`);
});

test("Die ausgelieferte Anrufkarte hat kein eigenes Übersetzungs- und kein eigenes Engine-Skript, nur Kartenskript und Brücke", async () => {
  const karte = (await ausgelieferteWidgets()).call;
  const skripte = skriptbloecke(karte);
  assert.deepEqual(skripte.map((skript) => skript === kartenSkript(karte)), [true, false], "die Seite trägt genau zwei Skripte: zuerst das Kartenskript, dann die Brücke");
});

test("Die Anrufkarte nutzt die gemeinsamen Werte statt eigener Kopien in src/ui/widgets/call/", async () => {
  const konstanten = await import("../../src/ui/widgets/call/konstanten.ts");
  const werte = Object.values(konstanten);
  for (const [name, wert, quelle] of GEMEINSAME_WERTE) {
    assert.equal(werte.includes(wert), false, `${ORDNER}/konstanten.ts stellt ${name} nicht selbst bereit, die Karte nimmt es aus ${quelle}`);
  }
  assert.equal("isRecord" in konstanten, false, `${ORDNER}/konstanten.ts hat keine eigene isRecord, die Karte nutzt istObjekt aus gemeinsam/ist-objekt.ts`);
  const [[, methode]] = GEMEINSAME_WERTE;
  const vorkommen = kartenSkript((await ausgelieferteWidgets()).call).split(JSON.stringify(methode)).length - 1;
  assert.equal(vorkommen, 1, "im Kartenskript steht METHOD_TOOL_RESULT genau einmal: Übersetzung und Karte nehmen es aus gemeinsam/nachrichten.ts");
});
