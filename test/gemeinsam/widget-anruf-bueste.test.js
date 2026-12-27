import assert from "node:assert/strict";
import { test } from "node:test";

import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const IM_BROWSER = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const KARTE = (await ausgelieferteWidgets()).call;
const NUMMER = "+492115550142";
const ABGEHOBEN = "2026-12-24T10:00:06.000Z";

const BUESTE = `(doc) => {
  for (const lauf of doc.getAnimations()) if (Number.isFinite(lauf.effect.getComputedTiming().endTime)) lauf.finish();
  const bild = doc.querySelector("[data-bueste]");
  if (!bild) return { bueste: "fehlt" };
  const stil = doc.defaultView.getComputedStyle(bild);
  const lage = new DOMMatrix(stil.transform);
  const rand = bild.getBoundingClientRect();
  const linie = doc.querySelector(".track").getBoundingClientRect();
  const zuSehen = bild.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && bild.naturalWidth > 0 && rand.width > 0;
  return {
    bueste: zuSehen ? "zu sehen" : "nicht zu sehen",
    bild: bild.src,
    deckkraft: Number(stil.opacity),
    neigungGrad: Math.round(Math.atan2(lage.b, lage.a) * 180 / Math.PI),
    linieZuSehen: linie.width > 0,
    linieEndetVorDerBueste: linie.right <= rand.left,
    wirdVorgelesen: bild.closest('[aria-hidden="true"]') === null && bild.getAttribute("alt") !== "",
  };
}`;

function karte({ to = NUMMER, stand, breite = 440 } = {}) {
  const gestartet = { call_id: "c1", to, status: "dialing", answered_at: null, duration_s: 0 };
  return {
    html: KARTE,
    breite,
    werkzeugergebnis: { structuredContent: gestartet },
    ...(stand && { antworten: { get_call_status: { structuredContent: { ...gestartet, ...stand } } } }),
  };
}

test("Anrufkarte: Solange keine Daten zum Anruf da sind, ist keine Büste zu sehen, mit den ersten Daten erscheint sie, auch ohne Rufnummer", IM_BROWSER, async () => {
  const gesehen = await zeigeKarten(chrome, [{ html: KARTE, breite: 440 }, karte(), karte({ to: null })], BUESTE);
  assert.deepEqual(gesehen.map(({ bueste }) => bueste), ["nicht zu sehen", "zu sehen", "zu sehen"]);
});

test("Anrufkarte: Vier Rufnummern mit verschiedener Büste zeigen vier verschiedene Bilder, dieselbe Nummer mit Leerzeichen zeigt dasselbe", IM_BROWSER, async () => {
  const nummern = ["+492115550143", "+14155550142", "+492115550141", "+492115550142", "+49 211 555 01 42"];
  const gesehen = await zeigeKarten(chrome, nummern.map((to) => karte({ to })), BUESTE);
  assert.deepEqual(gesehen.map(({ bueste }) => bueste), nummern.map(() => "zu sehen"));
  const bilder = gesehen.map(({ bild }) => bild);
  assert.equal(new Set(bilder.slice(0, 4)).size, 4, "Anzahl verschiedener Büsten bei vier Nummern");
  assert.ok(bilder[3] === bilder[4], "dieselbe Nummer zeigt mit und ohne Leerzeichen dieselbe Büste");
});

for (const { fall, stand, deckkraft, neigungGrad } of [
  { fall: "Solange es klingelt, ist die Büste blass und geneigt", stand: { status: "dialing" }, deckkraft: 0.5, neigungGrad: 7 },
  { fall: "Hebt jemand ab, steht die Büste aufrecht und kräftig da", stand: { status: "in_progress" }, deckkraft: 1, neigungGrad: 0 },
  { fall: "Scheitert ein Anruf nach dem Abheben, bleibt die Büste aufrecht und kräftig", stand: { status: "failed", answered_at: ABGEHOBEN, duration_s: 42 }, deckkraft: 1, neigungGrad: 0 },
  { fall: "Nimmt niemand ab, bleibt die Büste blass und geneigt", stand: { status: "failed", failure_reason: "no-answer" }, deckkraft: 0.5, neigungGrad: 7 },
]) {
  test(`Anrufkarte: ${fall}`, IM_BROWSER, async () => {
    const [gesehen] = await zeigeKarten(chrome, [karte({ stand })], BUESTE);
    assert.deepEqual(
      { bueste: gesehen.bueste, deckkraft: gesehen.deckkraft, neigungGrad: gesehen.neigungGrad },
      { bueste: "zu sehen", deckkraft, neigungGrad },
    );
  });
}

test("Anrufkarte: Die Linie endet bei 304 und 440 px Breite vor der Büste", IM_BROWSER, async () => {
  const gesehen = await zeigeKarten(chrome, [304, 440].map((breite) => karte({ breite, stand: { status: "in_progress" } })), BUESTE);
  assert.deepEqual(
    gesehen.map(({ linieZuSehen, linieEndetVorDerBueste }) => ({ linieZuSehen, linieEndetVorDerBueste })),
    [304, 440].map(() => ({ linieZuSehen: true, linieEndetVorDerBueste: true })),
  );
});

test("Anrufkarte: Ein Vorleseprogramm liest die Büste nicht vor", IM_BROWSER, async () => {
  const [{ bueste, wirdVorgelesen }] = await zeigeKarten(chrome, [karte()], BUESTE);
  assert.deepEqual({ bueste, wirdVorgelesen }, { bueste: "zu sehen", wirdVorgelesen: false });
});
