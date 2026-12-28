import assert from "node:assert/strict";
import { test } from "node:test";
import { alsGlobal, fluegelBrowser, SCHRITT_MS } from "../helpers/fluegel-browser.js";
import { mount } from "../../src/ui/widgets/gemeinsam/fluegel-animation.ts";

const BILDER = 12;
const BREITE_PX = 200;
const HOEHE_PX = 400;

function mitFluegel({ bild, dokument }, pruefe) {
  const browser = fluegelBrowser();
  const host = dokument ? { ...browser.host, ownerDocument: dokument } : browser.host;
  const zuruecksetzen = alsGlobal(browser.fenster);
  try {
    mount(host, { image: bild ?? browser.bild });
    return pruefe(() => [browser.bisher(), ...browser.bilder(BILDER)]);
  } finally {
    zuruecksetzen();
  }
}

function zeigtFluegel(bilder) {
  return bilder.some((bild) => bild.includes("drawImage:"));
}

function dokumentMitPixeln(getImageData) {
  return { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData }) }) };
}

const UNLESBAR = dokumentMitPixeln(() => {
  throw new Error("Pixel nicht lesbar");
});

function wartendesBild(anfang) {
  const hoerer = [];
  const bild = {
    naturalHeight: 0,
    ...anfang,
    addEventListener: (art, rueckruf) => {
      if (art === "load") hoerer.push(rueckruf);
    },
  };
  const laedt = () => {
    Object.assign(bild, { complete: true, naturalWidth: BREITE_PX, naturalHeight: HOEHE_PX });
    for (const rueckruf of hoerer) rueckruf();
  };
  return { bild, laedt };
}

for (const { name, anfang } of [
  { name: "noch nicht geladen ist", anfang: { complete: false, naturalWidth: 0 } },
  { name: "als fertig gilt, aber keine Breite hat", anfang: { complete: true, naturalWidth: 0 } },
  { name: "schon Maße hat, aber nicht fertig ist", anfang: { complete: false, naturalWidth: BREITE_PX, naturalHeight: HOEHE_PX } },
]) {
  test(`Der Flügel erscheint erst nach load, wenn das Bild ${name}`, () => {
    const { bild, laedt } = wartendesBild(anfang);
    mitFluegel({ bild }, (weiter) => {
      assert.equal(zeigtFluegel(weiter()), false, "vor load ist kein Flügel zu sehen");
      laedt();
      assert.equal(zeigtFluegel(weiter()), true, "nach load ist der Flügel zu sehen");
    });
  });
}

test("Ein Bild ohne Höhe zeichnet nichts und bricht das Widget nicht ab", () => {
  const bild = { complete: true, naturalWidth: BREITE_PX, naturalHeight: 0 };
  assert.equal(mitFluegel({ bild, dokument: UNLESBAR }, (weiter) => zeigtFluegel(weiter())), false);
});

test("Sind die Pixel des Bildes nicht lesbar, erscheint trotzdem der ganze Flügel", () => {
  const deckend = dokumentMitPixeln(() => ({ data: new Uint8ClampedArray(BREITE_PX * HOEHE_PX * 4).fill(255) }));
  const gezeichnet = mitFluegel({ dokument: UNLESBAR }, (weiter) => weiter());
  const ganzerFluegel = mitFluegel({ dokument: deckend }, (weiter) => weiter());
  assert.equal(zeigtFluegel(gezeichnet), true, "der Flügel ist zu sehen");
  assert.ok(gezeichnet.join() === ganzerFluegel.join(), "es fehlt kein Teil des Flügels");
});

function umriss(bild) {
  const ecken = [...bild.matchAll(/lineTo:\[([^,]+),([^\]]+)\]/g)].map(([, x, y]) => [Number(x), Number(y)]);
  const [quer, hoch] = [0, 1].map((achse) => ecken.map((ecke) => ecke[achse]));
  return { links: Math.min(...quer), oben: Math.min(...hoch), rechts: Math.max(...quer), unten: Math.max(...hoch) };
}

const zeitSchritte = (sekunden) => Math.round((sekunden * 1000) / SCHRITT_MS);

for (const { nach, erwartet } of [
  { nach: 0.4, erwartet: { links: -3.6, oben: 15.4, rechts: 55.3, unten: 184.2 } },
  { nach: 2, erwartet: { links: -5.1, oben: 9.8, rechts: 61, unten: 180.1 } },
  { nach: 3.6, erwartet: { links: -5.8, oben: 14.7, rechts: 55.2, unten: 184.3 } },
  { nach: 5.2, erwartet: { links: -4.3, oben: 11.3, rechts: 58.5, unten: 180.5 } },
  { nach: 60, erwartet: { links: -2.3, oben: 13.9, rechts: 58.2, unten: 182.9 } },
]) {
  test(`Der ruhende Flügel schwebt langsam auf und ab: nach ${nach} s steht er dort, wo er immer stand`, () => {
    const browser = fluegelBrowser();
    const zuruecksetzen = alsGlobal(browser.fenster);
    try {
      mount(browser.host, { image: browser.bild, size: 86 });
      const gezeigt = umriss(browser.bilder(zeitSchritte(nach)).at(-1));
      const gerundet = Object.fromEntries(Object.entries(gezeigt).map(([kante, px]) => [kante, Math.round(px * 10) / 10]));
      assert.deepEqual(gerundet, erwartet);
    } finally {
      zuruecksetzen();
    }
  });
}
