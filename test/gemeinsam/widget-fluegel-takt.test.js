import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fingerabdruck } from "../helpers/fluegel-browser.js";
import { anrufkarteMitFluegel, referenzBilder } from "../helpers/anrufkarte-fluegel.js";
import { ausgelieferteWidgets, fluegelEngineAusKarte, kartenSkript } from "./hilfe-7235-widgets.js";

const FRAME_STEP_MS = 40;
const START_MS = 1000;
const FRAMES_PER_WING_CYCLE = 30;
const ACTIVE_FRAMES = [3, 6, 9, 12, 15, 18, 21];
const WIDGETS = await ausgelieferteWidgets();
const call = WIDGETS.call;
const ANRUFLISTE = WIDGETS.calls;

function rundung(_schluessel, wert) {
  return typeof wert === "number" ? Math.round(wert * 1000) / 1000 : wert;
}

const EINGEFROREN_BIS_MITTE = {
  classic: "2e20da8132000877c1e954c086b47315db1f763e90ef1892b19c6b258f8ab060",
  olympian: "ed9e9b361e3d36092315aaeb103d48bb82da7c1d2e1285e9e8978a434cf5c9cb",
};

function mountWing(status, preset) {
  let pendingFrame = null;
  let nowMs = START_MS;
  const callLog = [];
  const recorder = new Proxy({}, {
    get(_target, name) {
      return (...args) => { callLog.push(`${String(name)}:${JSON.stringify(args, rundung)}`); };
    },
    set() { return true; },
  });
  const canvas = { style: {}, parentNode: null, setAttribute() {}, getContext: () => recorder };
  const sandbox = {
    document: { visibilityState: "visible", createElement: () => canvas, addEventListener() {}, removeEventListener() {} },
    performance: { now: () => START_MS },
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    IntersectionObserver: function () { this.observe = () => {}; this.disconnect = () => {}; },
    requestAnimationFrame: (fn) => { pendingFrame = fn; return 1; },
    cancelAnimationFrame() { pendingFrame = null; },
  };
  sandbox.window = sandbox;
  sandbox.process = process;
  vm.createContext(sandbox);
  sandbox.HermesWingCanvas = fluegelEngineAusKarte(ANRUFLISTE, sandbox);
  const host = { appendChild: (el) => el, removeChild: (el) => el };
  const image = { complete: true, naturalWidth: 200, naturalHeight: 400 };
  const handle = sandbox.window.HermesWingCanvas.mount(host, { status, image, size: 112, preset });
  const step = (ms = FRAME_STEP_MS) => {
    nowMs += ms;
    callLog.length = 0;
    const run = pendingFrame;
    pendingFrame = null;
    run(nowMs);
    return callLog.join("|");
  };
  return { handle, step };
}

function folge(flug, anzahl) {
  const bilder = [];
  for (let i = 0; i < anzahl; i += 1) bilder.push(flug.step());
  return bilder;
}

function bildfolge(status, preset, anzahl) {
  return folge(mountWing(status, preset), anzahl);
}

test("Takt: die Anrufkarte des Neuentwurfs hat keinen drehenden Ring mehr, der Flügel allein gibt den Takt", () => {
  const css = [...call.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((treffer) => treffer[1]).join("\n");
  assert.doesNotMatch(css, /\.ring--spin|hermesRingSpin/);
  assert.doesNotMatch(call, /<[a-z][^>]*data-ring/);
});

for (const preset of ["classic", "olympian"]) {
  test(`Takt: Flügelschlag (${preset}) wiederholt sich nach genau 1,2 s`, () => {
    const bilder = bildfolge("working", preset, FRAMES_PER_WING_CYCLE + Math.max(...ACTIVE_FRAMES) + 2);
    for (const i of ACTIVE_FRAMES) {
      assert.equal(bilder[i + FRAMES_PER_WING_CYCLE], bilder[i], `Bild ${i}`);
      assert.notEqual(bilder[i + FRAMES_PER_WING_CYCLE + 1], bilder[i], `Bild ${i} versetzt`);
    }
  });
}

const MITTE_IM_SCHLAG = 6;
const BILDER_BIS_MITTE = MITTE_IM_SCHLAG + 1;

test("Preset: die ausgelieferte Engine zeichnet klassisch und olympian wie eingefroren", () => {
  for (const preset of ["classic", "olympian"]) {
    assert.equal(fingerabdruck(bildfolge("working", preset, BILDER_BIS_MITTE)), EINGEFROREN_BIS_MITTE[preset], preset);
  }
});

test("Preset: klassisch und olympian zeichnen mitten im Schlag verschieden", () => {
  const klassisch = bildfolge("working", "classic", BILDER_BIS_MITTE);
  const olympisch = bildfolge("working", "olympian", BILDER_BIS_MITTE);
  assert.notEqual(olympisch[MITTE_IM_SCHLAG], klassisch[MITTE_IM_SCHLAG]);
});

test("Preset: die Anrufkarte mountet ohne preset und zeigt die klassische Zeichnung", () => {
  const karte = anrufkarteMitFluegel(kartenSkript(call));
  karte.melde("in_progress");
  const gezeichnet = karte.fluegel.bilder(BILDER_BIS_MITTE);
  const [klassisch] = referenzBilder({ bild: karte.fluegel.bild, schritte: [["working", BILDER_BIS_MITTE]], preset: "classic" });
  const [olympisch] = referenzBilder({ bild: karte.fluegel.bild, schritte: [["working", BILDER_BIS_MITTE]], preset: "olympian" });
  assert.deepEqual(gezeichnet, klassisch, "die Engine der Karte zeichnet klassisch");
  assert.notDeepEqual(gezeichnet, olympisch, "die Engine der Karte zeichnet nicht olympian");
  const ohne = bildfolge("working", undefined, BILDER_BIS_MITTE);
  assert.equal(fingerabdruck(ohne), EINGEFROREN_BIS_MITTE.classic);
});
