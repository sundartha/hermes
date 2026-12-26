import assert from "node:assert/strict";
import { test } from "node:test";
import { alsGlobal, fluegelBrowser } from "../helpers/fluegel-browser.js";

const BILDER = 12;
const BREITE_PX = 200;
const HOEHE_PX = 400;

const geladen = await import("../../src/ui/widgets/gemeinsam/fluegel-animation.ts").then(
  (modul) => ({ modul }),
  (fehler) => ({ fehler }),
);

function mitFluegel({ bild, dokument }, pruefe) {
  const browser = fluegelBrowser();
  const host = dokument ? { ...browser.host, ownerDocument: dokument } : browser.host;
  const zuruecksetzen = alsGlobal(browser.fenster);
  try {
    geladen.modul.mount(host, { image: bild ?? browser.bild, status: "working" });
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

test("Das Flügel-Modul lässt sich ohne window und document laden", () => {
  assert.equal(typeof globalThis.window, "undefined");
  assert.equal(typeof globalThis.document, "undefined");
  assert.ifError(geladen.fehler);
});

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
