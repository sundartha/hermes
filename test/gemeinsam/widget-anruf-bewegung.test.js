import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { kartenFluegel, referenzBilder } from "../helpers/anrufkarte-fluegel.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const ANRUF = (await ausgelieferteWidgets()).call;
const ERGEBNIS = "ui/notifications/tool-result";
const BILDER_VOR_DEM_ANSTOSS = 5;
const BILDER_NACH_DEM_ANSTOSS = 8;

function stil() {
  const bloecke = [...ANRUF.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
  return bloecke.join("\n").replace(/\s+/g, "");
}

function regel(css, selektor) {
  const name = selektor.replace(/\s+/g, "");
  const start = css.indexOf("}" + name + "{");
  assert.notEqual(start, -1, "Regel " + selektor + " fehlt");
  return css.slice(start + name.length + 2, css.indexOf("}", start + 1));
}

function knoten() {
  return { className: "", style: {}, _text: "", children: [], firstChild: null, get textContent() { return this._text; }, set textContent(w) { this._text = w; }, setAttribute() {}, removeAttribute() {}, addEventListener() {} };
}

function karte(optionen = {}) {
  const anstoss = knoten();
  const takt = [];
  anstoss.addEventListener = (art, f) => takt.push({ art, f });
  const fluegel = kartenFluegel();
  const elemente = { "[data-wing-nudge]": anstoss, ".w": knoten(), "[data-wing-canvas]": knoten(), "[data-wing] img": knoten(), "[data-wing]": knoten() };
  const hoerer = [];
  const kartenDokument = { documentElement: { lang: "" }, querySelectorAll: () => [], querySelector: (sel) => elemente[sel] ?? null, createElement: knoten };
  const fenster = {
    document: optionen.ohneEngine ? kartenDokument : fluegel.dokument(kartenDokument),
    addEventListener: (art, f) => hoerer.push({ art, f }),
    parent: { postMessage() {} },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: (f) => (f(), 1),
    clearTimeout() {},
    ...(optionen.ohneEngine ? {} : fluegel.globale),
  };
  fenster.window = fenster;
  const kontext = vm.createContext(fenster);
  vm.runInContext(kartenSkript(ANRUF), kontext);
  if (!optionen.ohneEngine) fluegel.naechstesBild();
  const melde = (status) => hoerer.filter((h) => h.art === "message").forEach((h) => h.f({ data: { method: ERGEBNIS, params: { structuredContent: { call_id: "c1", status } } } }));
  return { melde, takt, fluegel };
}

test("widget-anruf K6: bei reduzierter Bewegung stehen Punkt, Pille, Linie und Flügel-Anstoß still", () => {
  assert.match(stil(), /@media\(prefers-reduced-motion:reduce\)\{\.runner,\.anstoss\{animation:none!important\}\.pill,\.pill>\*,\.pill::before,\.track,\.track::after\{transition:none\}\}/);
});

test("widget-anruf K5: der Flügel wird beim Wählen alle 2 s mit connecting neu angestoßen, nur beim Wählen und nicht bei reduzierter Bewegung", () => {
  const css = stil();
  assert.match(regel(css, ".ph-dial .anstoss"), /^display:block;animation:anstoss2slinearinfinite$/);
  assert.match(regel(css, ".anstoss"), /^display:none;/);
  assert.match(css, /@keyframesanstoss\{to\{opacity:\.01\}\}/);
  assert.match(css, /\{\.runner,\.anstoss\{animation:none!important\}/);
  const s = karte();
  assert.deepEqual(s.takt.map((t) => t.art), ["animationiteration"]);
  const vorher = s.fluegel.bilder(BILDER_VOR_DEM_ANSTOSS);
  s.takt[0].f();
  const danach = s.fluegel.bilder(BILDER_NACH_DEM_ANSTOSS);
  const [erwartetVorher, erwartetIdle, erwartetDanach] = referenzBilder({
    bild: s.fluegel.bild,
    schritte: [["connecting", BILDER_VOR_DEM_ANSTOSS], ["idle", 0], ["connecting", BILDER_NACH_DEM_ANSTOSS]],
  });
  assert.ok(danach.length > 0, "die Engine der Karte zeichnet nach dem Anstoß");
  assert.deepEqual([vorher, danach], [erwartetVorher, [...erwartetIdle, ...erwartetDanach]], "der Anstoß setzt die Engine auf idle und dann wieder auf connecting");
  assert.match(ANRUF, /<span class="anstoss" data-wing-nudge aria-hidden="true"><\/span>/);
});

test("widget-anruf K5: ohne Flügel-Engine bleibt der Anstoß ohne Wirkung und ohne Fehler", () => {
  const s = karte({ ohneEngine: true });
  assert.doesNotThrow(() => s.takt[0].f());
  assert.deepEqual(s.fluegel.neueLeinwaende, []);
});

