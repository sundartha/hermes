import { createHash } from "node:crypto";

export const START_MS = 1000;
export const SCHRITT_MS = 40;
const RUNDUNG = 1000;
const BILD_BREITE_PX = 200;
const BILD_HOEHE_PX = 400;
const RGBA_STELLEN = 4;
const ALPHA_STELLE = 3;
const DECKKRAFT_VOLL = 255;
const TINTE_BIS_SPALTE_ANTEIL = 0.6;
const TINTE_AB_ZEILE_ANTEIL = 0.1;

function runden(_schluessel, wert) {
  return typeof wert === "number" ? Math.round(wert * RUNDUNG) / RUNDUNG : wert;
}

function tintenbild(breite, hoehe) {
  const daten = new Uint8ClampedArray(breite * hoehe * RGBA_STELLEN);
  for (let zeile = Math.ceil(hoehe * TINTE_AB_ZEILE_ANTEIL); zeile < hoehe; zeile += 1) {
    for (let spalte = 0; spalte < breite * TINTE_BIS_SPALTE_ANTEIL; spalte += 1) {
      daten[(zeile * breite + spalte) * RGBA_STELLEN + ALPHA_STELLE] = DECKKRAFT_VOLL;
    }
  }
  return daten;
}

function tintendokument() {
  return {
    createElement() {
      const ebene = { width: 0, height: 0 };
      ebene.getContext = () => ({
        drawImage() {},
        getImageData: () => ({ data: tintenbild(ebene.width, ebene.height) }),
      });
      return ebene;
    },
  };
}

export function fluegelBrowser({ reduziert = false, pixelDichte = 1 } = {}) {
  const protokoll = [];
  const lauf = { naechstesBild: null, uhrMs: START_MS };
  const zeichenflaeche = new Proxy({}, {
    get(_ziel, name) {
      return (...argumente) => { protokoll.push(`${String(name)}:${JSON.stringify(argumente, runden)}`); };
    },
    set(_ziel, name, wert) {
      protokoll.push(`${String(name)}=${JSON.stringify(wert, runden)}`);
      return true;
    },
  });
  const leinwand = { style: {}, parentNode: null, setAttribute() {}, getContext: () => zeichenflaeche };
  const fenster = {
    document: { visibilityState: "visible", createElement: () => leinwand, addEventListener() {}, removeEventListener() {} },
    performance: { now: () => lauf.uhrMs },
    devicePixelRatio: pixelDichte,
    matchMedia: () => ({ matches: reduziert }),
    IntersectionObserver: function Beobachter() { this.observe = () => {}; this.disconnect = () => {}; },
    requestAnimationFrame: (rueckruf) => { lauf.naechstesBild = rueckruf; return 1; },
    cancelAnimationFrame() { lauf.naechstesBild = null; },
  };
  const host = { ownerDocument: tintendokument(), appendChild: (element) => element, removeChild: (element) => element };
  const bild = { complete: true, naturalWidth: BILD_BREITE_PX, naturalHeight: BILD_HOEHE_PX };

  function bisher() {
    const text = protokoll.join("|");
    protokoll.length = 0;
    return text;
  }

  function zeitVergeht(ms) {
    lauf.uhrMs += ms;
  }

  function naechstesBild(ms = SCHRITT_MS) {
    const rueckruf = lauf.naechstesBild;
    if (!rueckruf) return null;
    lauf.uhrMs += ms;
    protokoll.length = 0;
    lauf.naechstesBild = null;
    rueckruf(lauf.uhrMs);
    return bisher();
  }

  function bilder(hoechstens) {
    const folge = [];
    for (let nummer = 0; nummer < hoechstens; nummer += 1) {
      const bildText = naechstesBild();
      if (bildText === null) break;
      folge.push(bildText);
    }
    return folge;
  }

  return { fenster, host, bild, bisher, zeitVergeht, naechstesBild, bilder };
}

export function alsGlobal(fenster) {
  const werte = { ...fenster, window: globalThis };
  const vorher = Object.keys(werte).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  for (const [name, wert] of Object.entries(werte)) {
    Object.defineProperty(globalThis, name, { value: wert, configurable: true, writable: true, enumerable: true });
  }
  return () => {
    for (const [name, beschreibung] of vorher) {
      if (beschreibung) Object.defineProperty(globalThis, name, beschreibung);
      else delete globalThis[name];
    }
  };
}

export function fingerabdruck(folge) {
  return createHash("sha256").update(JSON.stringify(folge)).digest("hex");
}
