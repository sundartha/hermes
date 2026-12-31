import assert from "node:assert/strict";
import { test } from "node:test";
import crypto from "node:crypto";

import { nummerZeigen } from "../../src/ui/widgets/my-number/karte.ts";
import { legacySnapshotTestdatenbank } from "../mcp-draht-pfade.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { LAUFENDE_ANIMATIONEN, OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const NUMMER = (await ausgelieferteWidgets())["my-number"];
const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };

function knoten() {
  return {
    kinder: [],
    attribute: {},
    style: {},
    text: "",
    beobachter: [],
    get firstChild() {
      return this.kinder[0] ?? null;
    },
    get textContent() {
      return this.kinder.length ? this.kinder.map((k) => k.textContent).join("") : this.text;
    },
    set textContent(wert) {
      this.text = wert;
      this.kinder = [];
      this.beobachter.forEach((b) => b());
    },
    setAttribute(name, wert) {
      this.attribute[name] = wert;
    },
    appendChild(kind) {
      this.kinder.push(kind);
      return kind;
    },
    removeChild(kind) {
      this.kinder = this.kinder.filter((k) => k !== kind);
    },
  };
}

function angezeigt(wert) {
  const quelle = knoten();
  quelle.text = "—";
  const ziel = knoten();
  const document = {
    querySelector: (sel) => ({ '[data-mcp="number"]': quelle, ".nummer": ziel })[sel] ?? null,
    createElement: knoten,
  };
  class MutationObserver {
    constructor(rueckruf) {
      this.rueckruf = rueckruf;
    }
    observe(beobachtet) {
      beobachtet.beobachter.push(this.rueckruf);
    }
  }
  nummerZeigen(document, MutationObserver);
  quelle.textContent = wert;
  return { gruppen: ziel.kinder.map((k) => k.textContent), vorgelesen: ziel.attribute["aria-label"] };
}

const GLIEDERUNG = [
  ["schon gegliedert", "+49 211 5550142", ["+49", "211", "5550142"]],
  ["Deutschland", "+492115550142", ["+49", "211", "555", "01", "42"]],
  ["Deutschland, kurz", "+49211555123", ["+49", "211", "555", "123"]],
  ["Deutschland, Gruppen bis zum Zweierrest", "+493012345678", ["+49", "301", "234", "56", "78"]],
  ["zu kurz zum Gliedern", "+4930123", ["+4930123"]],
  ["USA", "+14155550100", ["+1", "415", "555", "01", "00"]],
  ["Luxemburg", "+352661234567", ["+352", "661", "234", "567"]],
  ["Irland", "+353871234567", ["+353", "871", "234", "567"]],
  ["Tschechien", "+420601234567", ["+420", "601", "234", "567"]],
  ["Russland", "+79161234567", ["+7", "916", "123", "45", "67"]],
  ["keine Vorwahl beginnt mit 0", "+0123456789", ["+0123456789"]],
  ["keine Nummer, sondern Text", "abc", ["abc"]],
  ["leer", "", ["—"]],
  ["nur Leerzeichen", "   ", ["—"]],
];

for (const [name, nummer, gruppen] of GLIEDERUNG) {
  test(`Nummernkarte, ${name}: „${nummer}“ erscheint als „${gruppen.join(" ")}“ und wird so vorgelesen`, () => {
    assert.deepEqual(angezeigt(nummer), { gruppen, vorgelesen: gruppen.join(" ") });
  });
}

test("Nummernkarte: solange keine Nummer da ist, steht „—“ in der Karte", OPTIONS, async () => {
  const messung = `(doc) => doc.querySelector(".nummer").innerText.trim()`;
  assert.deepEqual(await zeigeKarten(chrome, [{ html: NUMMER, breite: 420 }], messung), ["—"]);
});

test("Nummernkarte: wer reduzierte Bewegung eingestellt hat, sieht keine Animation", OPTIONS, async () => {
  const fall = { html: NUMMER, breite: 420, werkzeugergebnis: { structuredContent: { number: "+492115550142" } } };
  const faelle = ["no-preference", "reduce"].map((bewegung) => ({ ...fall, bewegung }));
  const [normal, reduziert] = await zeigeKarten(chrome, faelle, LAUFENDE_ANIMATIONEN);
  assert.ok(normal.length > 0, "ohne die Einstellung bewegt sich die Karte, sonst misst dieser Fall nichts");
  assert.deepEqual(reduziert, []);
});

test("Nummernkarte: die Ressourcen-Adresse trägt den SHA-256 des ausgelieferten HTML als Kennung", async () => {
  const kennung = crypto.createHash("sha256").update(NUMMER, "utf8").digest("hex");
  const { inhalte } = await legacySnapshotTestdatenbank({ MCP_UI_ENABLED: "true" }, { ressourcen: true });
  const uris = Object.keys(inhalte).filter((uri) => uri.startsWith("ui://hermes/my-number/"));
  assert.deepEqual(uris, [`ui://hermes/my-number/${kennung}.html`]);
});
