import assert from "node:assert/strict";
import { test } from "node:test";

import { mount } from "../../src/ui/widgets/gemeinsam/fluegel-animation.ts";
import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";

const karte = await import("../../src/ui/widgets/calls/karte.ts").catch(() => ({}));

const ERGEBNIS = "ui/notifications/tool-result";
const FLUEGEL_GROESSE_PX = 48;
const RUHE_BILDRATE = 24;
const BILD_SRC = "data:image/png;base64,x";

function karteStarten(fenster) {
  assert.equal(typeof karte.karteStarten, "function", "src/ui/widgets/calls/karte.ts stellt karteStarten(fenster) bereit");
  karte.karteStarten(fenster);
}

function element() {
  const attribute = {};
  let text = "";
  return {
    style: {},
    className: "",
    classList: { add() {} },
    children: [],
    get textContent() {
      return text;
    },
    set textContent(wert) {
      text = wert;
    },
    getAttribute: (name) => attribute[name] ?? null,
    setAttribute: (name, wert) => {
      attribute[name] = wert;
    },
  };
}

function seite({ leer = false } = {}) {
  const ablauf = [];
  const montiert = [];
  const hoerer = [];
  const gesetzt = {};
  const kopf = { vor: element(), zahl: element(), nach: element() };
  const liste = element();
  const fluegel = { style: {} };
  const knoten = {
    '[data-mcp="calls"]': liste,
    '[data-kopf="vor"]': kopf.vor,
    '[data-kopf="zahl"]': kopf.zahl,
    '[data-kopf="nach"]': kopf.nach,
    "[data-wing-canvas]": { dataset: { wingSize: String(FLUEGEL_GROESSE_PX) }, style: {} },
    ".wing img": { src: BILD_SRC, style: {} },
    ".wing": fluegel,
  };
  const documentElement = { lang: "" };
  const fenster = {
    document: {
      documentElement,
      readyState: "complete",
      querySelector: (auswahl) => (leer ? null : (knoten[auswahl] ?? null)),
      querySelectorAll: () => [],
      createElement: () => element(),
      addEventListener() {},
    },
    MutationObserver: class {
      observe(ziel) {
        if (ziel === liste) ablauf.push("liste");
      }
    },
    addEventListener: (art, fn) => art === "message" && hoerer.push(fn),
  };
  Object.defineProperty(fenster, "HermesI18n", {
    get: () => gesetzt.HermesI18n,
    set: (wert) => {
      ablauf.push("uebersetzung");
      gesetzt.HermesI18n = wert;
    },
  });
  Object.defineProperty(fenster, "HermesWingCanvas", {
    get: () =>
      gesetzt.HermesWingCanvas && {
        mount: (host, optionen) => {
          ablauf.push("ruhender-fluegel");
          montiert.push({ host, optionen });
        },
      },
    set: (wert) => {
      ablauf.push("fluegel-engine");
      gesetzt.HermesWingCanvas = wert;
    },
  });
  const melde = (daten) => {
    for (const fn of hoerer) fn({ data: daten });
  };
  return { fenster, gesetzt, ablauf, montiert, kopf, knoten, documentElement, fluegel, melde };
}

const ersteSchritte = (ablauf) => [...new Set(ablauf)];

test("Anrufkarte aus Datei: karteStarten setzt HermesI18n mit uebersetze, observe und locale en", () => {
  const s = seite();
  karteStarten(s.fenster);
  const i18n = s.gesetzt.HermesI18n;
  assert.equal(typeof i18n?.uebersetze, "function", "HermesI18n.uebersetze ist gesetzt");
  assert.equal(typeof i18n?.observe, "function", "HermesI18n.observe ist gesetzt");
  assert.equal(i18n?.locale, "en", "die Karte startet mit locale en");
});

test("Anrufkarte aus Datei: HermesWingCanvas.mount ist das mount aus gemeinsam/fluegel-animation.ts", () => {
  const s = seite();
  karteStarten(s.fenster);
  assert.equal(s.gesetzt.HermesWingCanvas?.mount, mount, "die Karte stellt die gemeinsame Flügel-Engine bereit");
});

test("Anrufkarte aus Datei: ein Ergebnis mit zwei Anrufen in de setzt lang und die deutsche Überschrift mit dem Zahlwort", () => {
  const s = seite();
  karteStarten(s.fenster);
  s.melde({ method: ERGEBNIS, params: { _meta: anrufMeta("de"), structuredContent: { calls: [{}, {}] } } });
  assert.equal(s.documentElement.lang, "de", "lang ist die Anrufsprache");
  assert.deepEqual(
    [s.kopf.vor.textContent, s.kopf.zahl.textContent, s.kopf.nach.textContent],
    ["Hermes hat zuletzt", "zwei Anrufe", "geführt."],
    "die Überschrift steht auf Deutsch mit dem Zahlwort für 2",
  );
});

test("Anrufkarte aus Datei: der ruhende Flügel wird mit 48 px, 24 Bildern je Sekunde und Status idle eingesetzt", () => {
  const s = seite();
  karteStarten(s.fenster);
  assert.equal(s.montiert.length, 1, "der Flügel wird genau einmal eingesetzt");
  const [{ host, optionen }] = s.montiert;
  assert.equal(host, s.knoten["[data-wing-canvas]"], "eingesetzt wird in [data-wing-canvas]");
  assert.deepEqual(
    { size: optionen.size, fpsCap: optionen.fpsCap, status: optionen.status, src: optionen.src },
    { size: FLUEGEL_GROESSE_PX, fpsCap: RUHE_BILDRATE, status: "idle", src: BILD_SRC },
  );
  assert.equal(s.fluegel.style.display, "none", "das ruhende Bild des Flügels wird ausgeblendet");
});

test("Anrufkarte aus Datei: die Reihenfolge bleibt Übersetzung, Flügel-Engine, Liste, ruhender Flügel", () => {
  const s = seite();
  karteStarten(s.fenster);
  assert.deepEqual(ersteSchritte(s.ablauf), ["uebersetzung", "fluegel-engine", "liste", "ruhender-fluegel"]);
});

test("Anrufkarte aus Datei: ohne jedes Element wirft karteStarten nicht und setzt trotzdem HermesI18n und HermesWingCanvas", () => {
  const s = seite({ leer: true });
  assert.doesNotThrow(() => karteStarten(s.fenster), "ohne Liste und ohne Flügel wirft der Start nicht");
  assert.equal(typeof s.gesetzt.HermesI18n?.uebersetze, "function", "die Übersetzung ist trotzdem eingerichtet");
  assert.equal(s.gesetzt.HermesWingCanvas?.mount, mount, "die Flügel-Engine ist trotzdem bereit");
  assert.deepEqual(s.montiert, [], "ohne Montagestelle wird kein Flügel eingesetzt");
});

test("Anrufkarte aus Datei: start.ts startet die Karte im Fenster der Seite", async () => {
  const s = seite({ leer: true });
  globalThis.window = s.fenster;
  try {
    await import("../../src/ui/widgets/calls/start.ts").catch(() => ({}));
  } finally {
    delete globalThis.window;
  }
  assert.equal(typeof s.gesetzt.HermesI18n?.uebersetze, "function", "src/ui/widgets/calls/start.ts ruft karteStarten(window)");
  assert.equal(s.gesetzt.HermesWingCanvas?.mount, mount, "src/ui/widgets/calls/start.ts stellt die Flügel-Engine im Fenster bereit");
});
