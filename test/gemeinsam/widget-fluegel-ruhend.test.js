import assert from "node:assert/strict";
import { test } from "node:test";

import { setzeRuhendenFluegel } from "../../src/ui/widgets/gemeinsam/fluegel-ruhend.ts";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const BILD_SRC = "data:image/png;base64,x";

function seite({ mitEngine = true, mountWirft = false, host, bild, fluegel } = {}) {
  const aufrufe = [];
  const fenster = {};
  if (mitEngine) {
    fenster.HermesWingCanvas = {
      mount(ziel, optionen) {
        aufrufe.push({ ziel, optionen });
        if (mountWirft) throw new Error("kein 2D-Context");
      },
    };
  }
  const antworten = { "[data-wing-canvas]": host, ".wing img": bild, ".wing": fluegel };
  const dokument = { querySelector: (auswahl) => antworten[auswahl] ?? null };
  return { fenster, dokument, aufrufe };
}

function vollstaendig() {
  return { host: { dataset: { wingSize: "48" } }, bild: { style: {}, src: BILD_SRC }, fluegel: { style: {} } };
}

test("Ruhend: ohne Engine im Fenster geschieht nichts und nichts wirft", () => {
  const teile = vollstaendig();
  const { fenster, dokument } = seite({ ...teile, mitEngine: false });
  assert.doesNotThrow(() => setzeRuhendenFluegel(fenster, dokument));
  assert.equal(teile.fluegel.style.display, undefined, ".wing bleibt sichtbar");
});

test("Ruhend: wirft mount, wird der Fehler geschluckt und .wing bleibt sichtbar", () => {
  const teile = vollstaendig();
  const { fenster, dokument, aufrufe } = seite({ ...teile, mountWirft: true });
  assert.doesNotThrow(() => setzeRuhendenFluegel(fenster, dokument));
  assert.equal(aufrufe.length, 1, "mount wurde versucht");
  assert.equal(teile.fluegel.style.display, undefined, ".wing bleibt sichtbar");
});

const chrome = findChrome();
const IM_BROWSER = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const BILDER_HOECHSTENS = 60;

const FLUEGEL = `async (doc) => {
  const sichtbar = [...doc.querySelectorAll(".marke img, .marke canvas")].filter((teil) => teil.checkVisibility());
  const leinwand = sichtbar.find((teil) => teil.tagName === "CANVAS");
  if (!leinwand) return { fluegel: sichtbar.length, breite: 0, gezeichnet: false, bewegt: false };
  const { data } = leinwand.getContext("2d").getImageData(0, 0, leinwand.width, leinwand.height);
  const anfang = leinwand.toDataURL();
  let bewegt = false;
  for (let bild = 0; bild < ${String(BILDER_HOECHSTENS)} && !bewegt; bild += 1) {
    await new Promise((weiter) => requestAnimationFrame(weiter));
    bewegt = leinwand.toDataURL() !== anfang;
  }
  return { fluegel: sichtbar.length, breite: leinwand.getBoundingClientRect().width, gezeichnet: data.some((wert) => wert > 0), bewegt };
}`;

test("Anrufliste, Statuskarte und Nummernkarte zeigen genau einen Flügel, 48 px breit, er bewegt sich, außer bei reduzierter Bewegung", IM_BROWSER, async () => {
  const widgets = await ausgelieferteWidgets();
  const karten = ["calls", "agent-status", "my-number"];
  const faelle = karten.flatMap((karte) => ["no-preference", "reduce"].map((bewegung) => ({ karte, bewegung })));
  const gemessen = await zeigeKarten(chrome, faelle.map(({ karte, bewegung }) => ({ html: widgets[karte], breite: 420, bewegung })), FLUEGEL);
  assert.deepEqual(
    faelle.map((fall, i) => ({ ...fall, ...gemessen[i] })),
    faelle.map((fall) => ({ ...fall, fluegel: 1, breite: 48, gezeichnet: true, bewegt: fall.bewegung === "no-preference" })),
  );
});
