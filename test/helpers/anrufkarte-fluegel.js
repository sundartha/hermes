import vm from "node:vm";

import { mount } from "../../src/ui/widgets/gemeinsam/fluegel-animation.ts";
import { alsGlobal, fluegelBrowser } from "./fluegel-browser.js";

export const KARTEN_FLUEGEL_PX = 72;
export const KARTEN_FPS = 60;
export const STATUS_BEIM_EINHAENGEN = "connecting";
export const FLUEGEL_PLATZ = "[data-wing-canvas]";
export const FLUEGEL_BILD = "[data-wing] img";

const BILD_QUELLE = "data:image/png;base64,FLUEGEL_DER_KARTE";

function fluegelBild(browser, geladen) {
  if (geladen) return { ...browser.bild, src: BILD_QUELLE };
  const hoerer = [];
  const bild = {
    complete: false,
    naturalWidth: 0,
    naturalHeight: 0,
    src: BILD_QUELLE,
    addEventListener: (art, rueckruf) => {
      if (art === "load") hoerer.push(rueckruf);
    },
  };
  bild.laedt = () => {
    Object.assign(bild, browser.bild);
    for (const rueckruf of hoerer) rueckruf();
  };
  bild.hoerer = hoerer;
  return bild;
}

export function kartenFluegel({ zeichenflaeche = true, bildGeladen = true } = {}) {
  const browser = fluegelBrowser();
  const { document: engineDokument, ...engineGlobale } = browser.fenster;
  const leinwand = engineDokument.createElement("canvas");
  if (!zeichenflaeche) leinwand.getContext = () => null;
  const neueLeinwaende = [];
  const neueBilder = [];
  const platz = {
    ownerDocument: browser.host.ownerDocument,
    kinder: [],
    style: {},
    appendChild: (kind) => {
      platz.kinder.push(kind);
      return kind;
    },
    removeChild: (kind) => kind,
    addEventListener() {},
  };

  class Bild {
    constructor() {
      neueBilder.push(this);
    }
  }

  const ersatz = new Map([[FLUEGEL_PLATZ, platz]]);

  function dokument(kartenDokument) {
    return {
      ...kartenDokument,
      querySelector: (auswahl) => {
        const vorhanden = kartenDokument.querySelector(auswahl);
        return vorhanden && ersatz.has(auswahl) ? ersatz.get(auswahl) : vorhanden;
      },
      visibilityState: engineDokument.visibilityState,
      addEventListener: kartenDokument.addEventListener ?? (() => {}),
      removeEventListener: kartenDokument.removeEventListener ?? (() => {}),
      createElement: (art) => {
        if (art !== "canvas") return kartenDokument.createElement(art);
        neueLeinwaende.push(leinwand);
        return leinwand;
      },
    };
  }

  const bild = fluegelBild(browser, bildGeladen);
  ersatz.set(FLUEGEL_BILD, bild);

  return {
    globale: { ...engineGlobale, Image: Bild, requestIdleCallback: (rueckruf) => rueckruf() },
    dokument,
    platz,
    bild,
    leinwand,
    neueLeinwaende,
    neueBilder,
    naechstesBild: browser.naechstesBild,
    bilder: browser.bilder,
  };
}

export function referenzBilder({ bild, schritte }) {
  const browser = fluegelBrowser();
  browser.fenster.requestAnimationFrame(() => {});
  browser.naechstesBild();
  const zuruecksetzen = alsGlobal(browser.fenster);
  try {
    const griff = mount(browser.host, { size: KARTEN_FLUEGEL_PX, src: bild.src, image: bild, status: STATUS_BEIM_EINHAENGEN, fpsCap: KARTEN_FPS });
    return schritte.map(([status, anzahl]) => {
      griff.setStatus(status);
      return browser.bilder(anzahl);
    });
  } finally {
    zuruecksetzen();
  }
}

const WERKZEUGERGEBNIS = "ui/notifications/tool-result";

function kartenKnoten() {
  const hoerer = [];
  const knoten = {
    className: "",
    style: {},
    kinder: [],
    eigenerText: "",
    get textContent() {
      return knoten.eigenerText;
    },
    set textContent(wert) {
      knoten.eigenerText = String(wert);
    },
    get firstChild() {
      return knoten.kinder[0] ?? null;
    },
    appendChild: (kind) => {
      knoten.kinder.push(kind);
      return kind;
    },
    removeChild: (kind) => kind,
    setAttribute() {},
    removeAttribute() {},
    addEventListener: (art, rueckruf) => hoerer.push({ art, rueckruf }),
    loeseAus: (art) => {
      for (const eintrag of hoerer) if (eintrag.art === art) eintrag.rueckruf();
    },
  };
  return knoten;
}

export function anrufkarteMitFluegel(kartenSkript, optionen = {}) {
  const fluegel = kartenFluegel(optionen);
  const elemente = new Map();
  const hole = (auswahl) => {
    if (!elemente.has(auswahl)) elemente.set(auswahl, kartenKnoten());
    return elemente.get(auswahl);
  };
  const hoerer = [];
  const fenster = {
    document: fluegel.dokument({ documentElement: { lang: "" }, querySelector: hole, querySelectorAll: () => [], createElement: kartenKnoten }),
    parent: { postMessage() {} },
    addEventListener: (art, rueckruf) => {
      if (art === "message") hoerer.push(rueckruf);
    },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
    ...fluegel.globale,
  };
  fenster.window = fenster;
  const kontext = vm.createContext(fenster);
  vm.runInContext(kartenSkript, kontext);
  fluegel.naechstesBild();
  const melde = (status) => {
    for (const rueckruf of hoerer) rueckruf({ data: { method: WERKZEUGERGEBNIS, params: { structuredContent: { call_id: "c1", status } } } });
  };
  return { melde, hole, fluegel };
}
